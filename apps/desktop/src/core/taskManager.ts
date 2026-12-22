import type { JsonValue, Task } from '@workbench/sdk';
import type { PluginTaskHelpers } from '@workbench/sdk';
import { getBackend, describeError } from '../lib/bridge';
import { useUiStore } from '../state/uiStore';
import { eventBus } from './eventBus';

export type TaskHandler = (helpers: PluginTaskHelpers) => Promise<JsonValue | void>;

interface RegisteredHandler {
  pluginId: string | null;
  handler: TaskHandler;
}

export interface TaskRunOptions {
  maxAttempts?: number;
  payload?: JsonValue;
}

const MAX_CONCURRENT = 2;

/**
 * 前端任务执行器 + 内核任务账本的组合：
 * - Rust 端负责持久化状态机、重试次数、退避时间与错误日志
 * - 这里负责声明任务处理器、并发执行、AbortController 与到点重新认领
 */
class TaskManager {
  private initialized = false;
  private initPromise: Promise<void> | null = null;
  private handlers = new Map<string, RegisteredHandler>();
  private controllers = new Map<string, AbortController>();
  private timers = new Map<string, number>();
  private pending: string[] = [];
  private runningCount = 0;
  private tasksCache: Task[] = [];
  private listeners = new Set<() => void>();

  async init(): Promise<void> {
    if (this.initialized) return;
    if (this.initPromise) return this.initPromise;
    this.initPromise = (async () => {
      const backend = getBackend();
      await backend.taskRecoverStale('应用上次退出时任务尚未完成，执行上下文已释放；请回到来源插件重新发起');
      this.initialized = true;
      await this.refresh();
    })();
    try {
      await this.initPromise;
    } finally {
      this.initPromise = null;
    }
  }

  subscribe = (listener: () => void): (() => void) => {
    this.listeners.add(listener);
    return () => {
      this.listeners.delete(listener);
    };
  };

  getSnapshot = (): Task[] => this.tasksCache;

  getTask(id: string): Task | undefined {
    return this.tasksCache.find((task) => task.id === id);
  }

  canRetry(id: string): boolean {
    const task = this.getTask(id);
    return Boolean(task && (task.status === 'failed' || task.status === 'cancelled') && this.handlers.has(id));
  }

  canCancel(id: string): boolean {
    const task = this.getTask(id);
    return Boolean(task && ['queued', 'running', 'retry_wait'].includes(task.status) && !task.cancelRequested);
  }

  isRunning(id: string): boolean {
    return this.controllers.has(id);
  }

  private notify(): void {
    for (const listener of [...this.listeners]) listener();
    const pendingCount = this.tasksCache.filter((task) =>
      ['queued', 'running', 'retry_wait'].includes(task.status),
    ).length;
    useUiStore.getState().setPendingTaskCount(pendingCount);
    eventBus.emit('tasks:changed', undefined);
  }

  private merge(task: Task): void {
    const index = this.tasksCache.findIndex((item) => item.id === task.id);
    if (index >= 0) {
      const next = [...this.tasksCache];
      next[index] = task;
      this.tasksCache = next;
    } else {
      this.tasksCache = [task, ...this.tasksCache];
    }
    this.notify();
  }

  async refresh(): Promise<void> {
    try {
      this.tasksCache = await getBackend().taskList(200);
    } catch (error) {
      console.warn('[task-manager] refresh failed', describeError(error));
    }
    this.notify();
  }

  private removePending(id: string): void {
    this.pending = this.pending.filter((pendingId) => pendingId !== id);
  }

  private clearTimer(id: string): void {
    const timer = this.timers.get(id);
    if (timer !== undefined) {
      window.clearTimeout(timer);
      this.timers.delete(id);
    }
  }

  private scheduleRetry(task: Task): void {
    this.clearTimer(task.id);
    const due = task.nextRetryAt ? new Date(task.nextRetryAt).getTime() : Date.now() + 1000;
    const delay = Math.max(60, due - Date.now() + 80);
    const timer = window.setTimeout(() => {
      this.timers.delete(task.id);
      if (!this.handlers.has(task.id)) return;
      if (!this.pending.includes(task.id)) this.pending.push(task.id);
      this.pump();
    }, delay);
    this.timers.set(task.id, timer);
  }

  async run(
    pluginId: string | null,
    title: string,
    handler: TaskHandler,
    options: TaskRunOptions = {},
  ): Promise<string> {
    if (!this.initialized) await this.init();
    const backend = getBackend();
    const task = await backend.taskCreate({
      pluginId,
      title,
      maxAttempts: options.maxAttempts,
      payload: options.payload,
    });
    this.handlers.set(task.id, { pluginId, handler });
    if (!this.pending.includes(task.id)) this.pending.push(task.id);
    this.merge(task);
    this.pump();
    return task.id;
  }

  private pump(): void {
    while (this.runningCount < MAX_CONCURRENT && this.pending.length > 0) {
      const id = this.pending.shift();
      if (!id || !this.handlers.has(id)) continue;
      void this.execute(id);
    }
  }

  private async execute(id: string): Promise<void> {
    const registered = this.handlers.get(id);
    if (!registered) return;
    const backend = getBackend();
    this.runningCount += 1;
    let controller: AbortController | null = null;

    try {
      const task = await backend.taskClaim(id);
      this.merge(task);
      if (task.status !== 'running') return;

      controller = new AbortController();
      const activeController = controller;
      this.controllers.set(id, controller);

      const helpers: PluginTaskHelpers = {
        attempt: task.attempts,
        maxAttempts: task.maxAttempts,
        signal: activeController.signal,
        report: async (progress, message) => {
          if (activeController.signal.aborted) return;
          try {
            const updated = await backend.taskProgress(id, progress, message);
            this.merge(updated);
          } catch (error) {
            console.warn('[task-manager] progress update failed', describeError(error));
          }
        },
      };

      try {
        const result = await registered.handler(helpers);
        if (activeController.signal.aborted) {
          throw new DOMException('任务已取消', 'AbortError');
        }
        const completed = await backend.taskComplete(id, (result ?? null) as JsonValue | null);
        this.merge(completed);
        this.cleanupTerminal(id);
      } catch (error) {
        const aborted =
          activeController.signal.aborted || (error instanceof Error && error.name === 'AbortError');
        if (aborted) {
          try {
            const cancelled = await backend.taskFinishCancel(id);
            this.merge(cancelled);
          } catch (finishError) {
            console.warn('[task-manager] finish cancel failed', describeError(finishError));
          }
        } else {
          try {
            const failed = await backend.taskFail(id, describeError(error), true);
            this.merge(failed);
            if (failed.status === 'retry_wait') {
              this.scheduleRetry(failed);
            }
          } catch (failError) {
            console.error('[task-manager] recording failure failed', describeError(failError));
          }
        }
      }
    } catch (error) {
      console.warn('[task-manager] task execution failed before handler start', describeError(error));
    } finally {
      if (controller) this.controllers.delete(id);
      this.runningCount = Math.max(0, this.runningCount - 1);
      await this.refresh();
      this.pump();
    }
  }

  /** 任务进入终态后释放处理器引用（重试仅限于尚未被清理的终态任务）。 */
  private cleanupTerminal(id: string): void {
    this.clearTimer(id);
    this.controllers.delete(id);
    this.handlers.delete(id);
    this.removePending(id);
  }

  async cancel(id: string): Promise<void> {
    this.clearTimer(id);
    this.removePending(id);
    const updated = await getBackend().taskCancel(id);
    this.merge(updated);
    if (updated.status === 'running' && updated.cancelRequested) {
      this.controllers.get(id)?.abort();
    }
  }

  /**
   * 停用插件时回收该插件的全部任务：清除待执行 / 重试定时器、请求内核取消并中止正在运行的处理函数。
   * 释放处理器引用后，即使插件已被停用，也不会有遗留闭包继续运行或重试。
   */
  async cancelForPlugin(pluginId: string): Promise<number> {
    const owned = [...this.handlers.entries()].filter(([, registered]) => registered.pluginId === pluginId);
    if (owned.length === 0) return 0;
    const backend = getBackend();
    let cancelled = 0;
    for (const [id] of owned) {
      this.clearTimer(id);
      this.removePending(id);
      this.handlers.delete(id);
      const controller = this.controllers.get(id);
      this.controllers.delete(id);
      const task = this.tasksCache.find((item) => item.id === id);
      if (task && ['queued', 'running', 'retry_wait'].includes(task.status)) {
        try {
          const updated = await backend.taskCancel(id);
          this.merge(updated);
          cancelled += 1;
        } catch (error) {
          console.warn('[task-manager] cancel plugin task failed', describeError(error));
        }
      }
      controller?.abort();
    }
    await this.refresh();
    this.pump();
    return cancelled;
  }

  async retry(id: string): Promise<void> {
    if (!this.handlers.has(id)) {
      throw new Error('该任务来自已结束的会话或已停用的插件，请回到原插件重新发起');
    }
    this.clearTimer(id);
    const retried = await getBackend().taskRetry(id);
    this.merge(retried);
    if (!this.pending.includes(id)) this.pending.push(id);
    this.pump();
  }

  async clearFinished(): Promise<number> {
    for (const task of this.tasksCache) {
      if (['completed', 'failed', 'cancelled'].includes(task.status)) {
        this.handlers.delete(task.id);
        this.clearTimer(task.id);
        this.removePending(task.id);
      }
    }
    const removed = await getBackend().taskClearFinished();
    await this.refresh();
    return removed;
  }

  /** 仅用于测试隔离。 */
  resetForTests(): void {
    for (const timer of this.timers.values()) window.clearTimeout(timer);
    this.timers.clear();
    this.controllers.forEach((controller) => controller.abort());
    this.controllers.clear();
    this.handlers.clear();
    this.pending = [];
    this.runningCount = 0;
    this.initialized = false;
    this.initPromise = null;
    this.tasksCache = [];
  }
}

export const taskManager = new TaskManager();
