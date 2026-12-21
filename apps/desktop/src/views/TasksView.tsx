import { useMemo, useState, useSyncExternalStore } from 'react';
import type { Task, TaskStatus } from '@workbench/sdk';
import {
  Badge,
  Button,
  Callout,
  DataTable,
  Dialog,
  DialogContent,
  EmptyState,
  Icon,
  PageHeader,
  Progress,
  SegmentedControl,
  toast,
  type DataTableColumn,
  type Tone,
} from '@workbench/ui';
import { taskManager } from '../core/taskManager';
import { describeError } from '../lib/bridge';
import { formatDateTime, percent, prettyJson, relativeTime } from '../lib/format';
import { useUiStore } from '../state/uiStore';

type TaskFilter = 'all' | 'active' | 'completed' | 'failed';

const STATUS_META: Record<TaskStatus, { label: string; tone: Tone }> = {
  queued: { label: '排队中', tone: 'neutral' },
  running: { label: '执行中', tone: 'accent' },
  retry_wait: { label: '等待重试', tone: 'warning' },
  completed: { label: '已完成', tone: 'success' },
  failed: { label: '失败', tone: 'danger' },
  cancelled: { label: '已取消', tone: 'neutral' },
};

const ACTIVE_STATUSES: TaskStatus[] = ['queued', 'running', 'retry_wait'];
const TERMINAL_STATUSES: TaskStatus[] = ['completed', 'failed', 'cancelled'];

function isActive(task: Task): boolean {
  return ACTIVE_STATUSES.includes(task.status);
}

function isTerminal(task: Task): boolean {
  return TERMINAL_STATUSES.includes(task.status);
}

function progressTone(task: Task): 'accent' | 'success' | 'warning' | 'danger' {
  if (task.status === 'failed') return 'danger';
  if (task.status === 'retry_wait') return 'warning';
  if (task.status === 'completed') return 'success';
  return 'accent';
}

export function TasksView() {
  const setActiveView = useUiStore((state) => state.setActiveView);
  const tasks = useSyncExternalStore(taskManager.subscribe, taskManager.getSnapshot);

  const [filter, setFilter] = useState<TaskFilter>('all');
  const [detailId, setDetailId] = useState<string | null>(null);
  const [busyId, setBusyId] = useState<string | null>(null);
  const [refreshing, setRefreshing] = useState(false);
  const [confirmClear, setConfirmClear] = useState(false);
  const [clearing, setClearing] = useState(false);

  const counts = useMemo(
    () => ({
      all: tasks.length,
      active: tasks.filter(isActive).length,
      completed: tasks.filter((task) => task.status === 'completed').length,
      failed: tasks.filter((task) => task.status === 'failed' || task.status === 'cancelled').length,
      retryWait: tasks.filter((task) => task.status === 'retry_wait').length,
      terminal: tasks.filter(isTerminal).length,
    }),
    [tasks],
  );

  const filtered = useMemo(() => {
    switch (filter) {
      case 'active':
        return tasks.filter(isActive);
      case 'completed':
        return tasks.filter((task) => task.status === 'completed');
      case 'failed':
        return tasks.filter((task) => task.status === 'failed' || task.status === 'cancelled');
      default:
        return tasks;
    }
  }, [filter, tasks]);

  const detailTask = detailId ? tasks.find((task) => task.id === detailId) ?? null : null;

  const handleRefresh = async () => {
    setRefreshing(true);
    try {
      await taskManager.refresh();
    } finally {
      setRefreshing(false);
    }
  };

  const handleCancel = async (task: Task) => {
    setBusyId(task.id);
    try {
      await taskManager.cancel(task.id);
      toast({ title: '已请求取消任务', description: task.title, tone: 'neutral' });
    } catch (error) {
      toast({ title: '取消任务失败', description: describeError(error), tone: 'danger' });
    } finally {
      setBusyId(null);
    }
  };

  const handleRetry = async (task: Task) => {
    setBusyId(task.id);
    try {
      await taskManager.retry(task.id);
      toast({ title: '任务已重新排队', description: task.title, tone: 'success' });
    } catch (error) {
      toast({ title: '重试任务失败', description: describeError(error), tone: 'danger' });
    } finally {
      setBusyId(null);
    }
  };

  const handleClear = async () => {
    setClearing(true);
    try {
      const removed = await taskManager.clearFinished();
      setConfirmClear(false);
      if (detailId && detailTask && isTerminal(detailTask)) setDetailId(null);
      toast({ title: '已清理结束的任务记录', description: `共移除 ${removed} 条已完成、失败或取消的任务。`, tone: 'neutral' });
    } catch (error) {
      toast({ title: '清理任务记录失败', description: describeError(error), tone: 'danger' });
    } finally {
      setClearing(false);
    }
  };

  const columns: Array<DataTableColumn<Task>> = [
    {
      key: 'title',
      header: '任务',
      render: (task) => (
        <div className="task-cell-title">
          <span className="task-cell-title__name wb-truncate">{task.title}</span>
          <span className="task-cell-title__source wb-mono wb-truncate">{task.pluginId ?? 'shell · 内核任务'}</span>
        </div>
      ),
    },
    {
      key: 'status',
      header: '状态',
      width: '116px',
      render: (task) => {
        if (task.status === 'running' && task.cancelRequested) {
          return <Badge tone="warning" dot>正在取消</Badge>;
        }
        const meta = STATUS_META[task.status];
        return (
          <Badge tone={meta.tone} dot={task.status === 'running' || task.status === 'retry_wait'}>
            {meta.label}
          </Badge>
        );
      },
    },
    {
      key: 'progress',
      header: '进度',
      width: '190px',
      render: (task) => (
        <div className="task-progress">
          <div className="task-progress__row">
            <Progress value={task.progress} tone={progressTone(task)} label={`${task.title} 进度`} />
            <span className="task-progress__percent wb-mono">{percent(task.progress)}</span>
          </div>
          <span className="task-progress__message wb-truncate" title={task.message}>
            {task.message}
          </span>
        </div>
      ),
    },
    {
      key: 'attempts',
      header: '尝试',
      width: '68px',
      align: 'right',
      render: (task) => (
        <span className="wb-mono task-attempts">
          {task.attempts}/{task.maxAttempts}
        </span>
      ),
    },
    {
      key: 'updatedAt',
      header: '更新时间',
      width: '100px',
      align: 'right',
      render: (task) => (
        <span className="task-updated" title={formatDateTime(task.updatedAt)}>
          {relativeTime(task.updatedAt)}
        </span>
      ),
    },
    {
      key: 'actions',
      header: '操作',
      width: '132px',
      align: 'right',
      render: (task) => {
        const busy = busyId === task.id;
        if (taskManager.canCancel(task.id)) {
          return (
            <div className="row-actions" onClick={(event) => event.stopPropagation()}>
              <Button
                variant="ghost"
                size="sm"
                leadingIcon={<Icon name="square" size={12} />}
                loading={busy}
                onClick={() => void handleCancel(task)}
              >
                取消
              </Button>
            </div>
          );
        }
        if (taskManager.canRetry(task.id)) {
          return (
            <div className="row-actions" onClick={(event) => event.stopPropagation()}>
              <Button
                variant="secondary"
                size="sm"
                leadingIcon={<Icon name="rotate-ccw" size={13} />}
                loading={busy}
                onClick={() => void handleRetry(task)}
              >
                重试
              </Button>
            </div>
          );
        }
        return (
          <span className="task-no-action" title={task.status === 'failed' ? '执行上下文已释放，请回到来源插件重新发起' : undefined}>
            {task.status === 'failed' || task.status === 'cancelled' ? '—' : ''}
          </span>
        );
      },
    },
  ];

  return (
    <div className="page tasks-page">
      <PageHeader
        eyebrow="RUNTIME / TASK LEDGER"
        title="任务队列"
        meta={
          <Badge tone={counts.active > 0 ? 'accent' : 'neutral'} dot={counts.active > 0}>
            {counts.active > 0 ? `${counts.active} 个进行中` : '队列空闲'}
          </Badge>
        }
        description="内核持久化任务状态、尝试次数与退避时间，前端执行器负责运行、进度上报、AbortController 与到点重新认领。"
        actions={
          <>
            <Button
              variant="ghost"
              leadingIcon={<Icon name="refresh" size={15} className={refreshing ? 'wb-spin' : undefined} />}
              onClick={() => void handleRefresh()}
            >
              刷新
            </Button>
            <Button
              variant="secondary"
              leadingIcon={<Icon name="trash-2" size={15} />}
              disabled={counts.terminal === 0}
              onClick={() => setConfirmClear(true)}
            >
              清理已结束
            </Button>
          </>
        }
      />

      <div className="stat-strip">
        <div className="stat-tile">
          <span className="stat-tile__label">进行中</span>
          <span className="stat-tile__value wb-mono">{counts.active}</span>
          <span className="stat-tile__hint">排队、执行与等待重试</span>
        </div>
        <div className="stat-tile">
          <span className="stat-tile__label">等待重试</span>
          <span className="stat-tile__value wb-mono">{counts.retryWait}</span>
          <span className="stat-tile__hint">到期后自动重新认领</span>
        </div>
        <div className="stat-tile">
          <span className="stat-tile__label">已完成</span>
          <span className="stat-tile__value wb-mono">{counts.completed}</span>
          <span className="stat-tile__hint">进度 100% 且结果已落库</span>
        </div>
        <div className="stat-tile">
          <span className="stat-tile__label">失败 / 取消</span>
          <span className="stat-tile__value wb-mono">{counts.failed}</span>
          <span className="stat-tile__hint">保留错误信息与尝试记录</span>
        </div>
      </div>

      <div className="tasks-toolbar">
        <SegmentedControl<TaskFilter>
          value={filter}
          onChange={setFilter}
          ariaLabel="任务筛选"
          options={[
            { value: 'all', label: `全部 ${counts.all}` },
            { value: 'active', label: `进行中 ${counts.active}` },
            { value: 'completed', label: `已完成 ${counts.completed}` },
            { value: 'failed', label: `失败/取消 ${counts.failed}` },
          ]}
        />
        <span className="tasks-toolbar__hint">
          <Icon name="info" size={14} />
          并发上限 2 · 自动重试退避 1s → 2s → 4s
        </span>
      </div>

      <div data-testid="tasks-table">
      <DataTable<Task>
        ariaLabel="后台任务列表"
        columns={columns}
        rows={filtered}
        loading={false}
        getRowKey={(task) => task.id}
        onRowClick={(task) => setDetailId(task.id)}
        className="tasks-table"
        empty={
          tasks.length === 0 ? (
            <EmptyState
              icon={<Icon name="list-checks" size={20} />}
              title="队列里还没有任务"
              description="后台任务由插件通过任务 API 提交。启用「底座实验室」并运行一次链路自检，就能看到入队、首次失败、自动重试与完成的完整过程。"
              action={
                <Button variant="primary" leadingIcon={<Icon name="blocks" size={15} />} onClick={() => setActiveView('plugins')}>
                  前往插件中心
                </Button>
              }
            />
          ) : (
            <EmptyState
              compact
              icon={<Icon name="filter" size={18} />}
              title="当前筛选下没有任务"
              description="切换到「全部」查看其他状态的任务。"
              action={
                <Button variant="secondary" size="sm" onClick={() => setFilter('all')}>
                  查看全部任务
                </Button>
              }
            />
          )
        }
        footer={
          <>
            <span>
              共 {tasks.length} 条任务 · 当前显示 {filtered.length} 条
            </span>
            <span className="wb-mono">MAX CONCURRENCY 2</span>
          </>
        }
      />
      </div>

      <div className="tasks-note">
        <Icon name="shield-check" size={14} />
        <span>
          任务处理器是插件运行时里的 JS 闭包，不会序列化进数据库；应用重启后，未完成任务会被安全标记为失败，避免出现“永远运行中”的幽灵任务。
        </span>
      </div>

      <Dialog
        open={Boolean(detailTask)}
        onOpenChange={(open) => {
          if (!open) setDetailId(null);
        }}
      >
        {detailTask ? (
          <DialogContent
            size="lg"
            title={detailTask.title}
            description={`${detailTask.pluginId ?? 'shell · 内核任务'} · ${detailTask.id}`}
            footer={
              <>
                <Button variant="ghost" onClick={() => setDetailId(null)}>
                  关闭
                </Button>
                {taskManager.canCancel(detailTask.id) ? (
                  <Button
                    variant="secondary"
                    leadingIcon={<Icon name="square" size={13} />}
                    loading={busyId === detailTask.id}
                    onClick={() => void handleCancel(detailTask)}
                  >
                    取消任务
                  </Button>
                ) : null}
                {taskManager.canRetry(detailTask.id) ? (
                  <Button
                    variant="primary"
                    leadingIcon={<Icon name="rotate-ccw" size={14} />}
                    loading={busyId === detailTask.id}
                    onClick={() => void handleRetry(detailTask)}
                  >
                    重试任务
                  </Button>
                ) : null}
              </>
            }
          >
            <div className="task-detail">
              <div className="task-detail__status">
                <div className="task-detail__status-top">
                  <Badge tone={STATUS_META[detailTask.status].tone} dot>
                    {detailTask.status === 'running' && detailTask.cancelRequested ? '正在取消' : STATUS_META[detailTask.status].label}
                  </Badge>
                  <span className="wb-mono">
                    {percent(detailTask.progress)} · 尝试 {detailTask.attempts}/{detailTask.maxAttempts}
                  </span>
                </div>
                <Progress value={detailTask.progress} tone={progressTone(detailTask)} size="md" label="任务进度" />
                <p className="task-detail__message">{detailTask.message}</p>
              </div>

              {detailTask.error ? (
                <Callout tone={detailTask.status === 'retry_wait' ? 'warning' : 'danger'} title={detailTask.status === 'retry_wait' ? '上一次尝试的错误' : '错误信息'}>
                  {detailTask.error}
                </Callout>
              ) : null}

              {detailTask.status === 'failed' && !taskManager.canRetry(detailTask.id) ? (
                <Callout tone="neutral" title="执行上下文已释放">
                  该任务来自上一次会话或已停用的插件，处理器不再可用。请回到来源插件重新发起任务。
                </Callout>
              ) : null}

              <div className="task-detail__grid">
                <div>
                  <span>任务 ID</span>
                  <strong className="wb-mono">{detailTask.id}</strong>
                </div>
                <div>
                  <span>来源插件</span>
                  <strong className="wb-mono">{detailTask.pluginId ?? 'shell'}</strong>
                </div>
                <div>
                  <span>创建时间</span>
                  <strong>{formatDateTime(detailTask.createdAt)}</strong>
                </div>
                <div>
                  <span>最近更新</span>
                  <strong>{formatDateTime(detailTask.updatedAt)}</strong>
                </div>
                <div>
                  <span>完成时间</span>
                  <strong>{formatDateTime(detailTask.finishedAt)}</strong>
                </div>
                <div>
                  <span>下次重试</span>
                  <strong>{formatDateTime(detailTask.nextRetryAt)}</strong>
                </div>
              </div>

              {detailTask.payload !== null ? (
                <div>
                  <div className="record-detail__label">任务载荷</div>
                  <pre className="json-view wb-selectable">{prettyJson(detailTask.payload)}</pre>
                </div>
              ) : null}

              {detailTask.result !== null ? (
                <div>
                  <div className="record-detail__label">执行结果</div>
                  <pre className="json-view wb-selectable">{prettyJson(detailTask.result)}</pre>
                </div>
              ) : null}
            </div>
          </DialogContent>
        ) : null}
      </Dialog>

      <Dialog open={confirmClear} onOpenChange={setConfirmClear}>
        <DialogContent
          title="清理已结束的任务记录？"
          description={`将删除 ${counts.terminal} 条已完成、失败或取消的任务记录；运行中的任务不受影响。`}
          size="sm"
          footer={
            <>
              <Button variant="ghost" onClick={() => setConfirmClear(false)}>
                取消
              </Button>
              <Button variant="secondary" loading={clearing} onClick={() => void handleClear()}>
                确认清理
              </Button>
            </>
          }
        >
          <Callout tone="info" title="操作日志会保留">
            清理只移除任务账本中的终态记录，操作日志中仍会保留任务完成或失败的历史事件。
          </Callout>
        </DialogContent>
      </Dialog>
    </div>
  );
}
