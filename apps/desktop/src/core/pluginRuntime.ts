import {
  KERNEL_VERSION,
  formatSmartCopy,
  isKernelCompatible,
  normalizeFilename,
  parseManifest,
  verifyPluginExports,
  type DataRecord,
  type ExportRequest,
  type ExportResult,
  type JsonValue,
  type NetworkProvider,
  type NetworkRequest,
  type NetworkSecretStatus,
  type PluginContext,
  type PluginExample,
  type PluginManifest,
  type PluginModule,
  type PluginPermissionDeclaration,
  type PluginRuntimeStatus,
  type PluginState,
  type Task,
} from '@workbench/sdk';
import { toast } from '@workbench/ui';
import { discoveredPackages, type DiscoveredPackage } from '@/lib/pluginRegistry';
import { BridgeError, describeError, getBackend } from '../lib/bridge';
import { useUiStore } from '../state/uiStore';
import type { PluginViewEntry, RuntimePanel, RuntimePluginCommand } from './appTypes';
import { eventBus } from './eventBus';
import { taskManager } from './taskManager';

interface ValidPackage {
  packageKey: string;
  manifest: PluginManifest;
  load: () => Promise<unknown>;
}

interface InvalidPackage {
  packageKey: string;
  candidateId: string;
  version: string | null;
  error: string;
}

interface RuntimeStatus {
  status: PluginRuntimeStatus;
  error?: string;
}

interface ActiveEntry {
  packageKey: string;
  manifest: PluginManifest;
  module: PluginModule;
  ctx: PluginContext;
  cleanups: Array<() => void>;
  panels: RuntimePanel[];
  commands: RuntimePluginCommand[];
}

function normalizeModule(raw: unknown): PluginModule {
  if (!raw || typeof raw !== 'object') {
    throw new Error('插件入口必须默认导出或命名导出插件模块对象');
  }
  const record = raw as Record<string, unknown>;
  const candidate = record.default && typeof record.default === 'object' ? (record.default as PluginModule) : (record as PluginModule);
  return candidate;
}

function normalizeGranted(manifest: PluginManifest, granted: string[]): string[] {
  const wanted = new Set(granted);
  const result: string[] = [];
  for (const permission of manifest.permissions) {
    if (permission.required || wanted.has(permission.id)) result.push(permission.id);
  }
  return Array.from(new Set(result));
}

function declaredPermissions(manifest: PluginManifest): PluginPermissionDeclaration[] {
  return manifest.permissions;
}

class PluginRuntime {
  private validPackages = new Map<string, ValidPackage>();
  private invalidPackages: InvalidPackage[] = [];
  private states = new Map<string, PluginState>();
  private statuses = new Map<string, RuntimeStatus>();
  private active = new Map<string, ActiveEntry>();
  private examples = new Map<string, Map<string, PluginExample[]>>();
  private lastRandomPick = new Map<string, string>();
  private initialized = false;

  async init(): Promise<void> {
    if (this.active.size > 0) await this.deactivateAll();
    this.validPackages.clear();
    this.invalidPackages = [];
    this.states.clear();
    this.statuses.clear();
    this.publishContributions();

    for (const discovered of discoveredPackages) {
      this.classifyPackage(discovered);
    }

    const manifests = [...this.validPackages.values()].map((pkg) => pkg.manifest);
    const persisted = await getBackend().pluginsSync(manifests);
    for (const state of persisted) {
      const pkg = this.validPackages.get(state.pluginId);
      if (!pkg) continue;
      this.states.set(state.pluginId, state);
      if (!isKernelCompatible(pkg.manifest, KERNEL_VERSION)) {
        this.statuses.set(state.pluginId, {
          status: 'incompatible',
          error: `插件要求内核 ${pkg.manifest.kernel}，当前内核为 ${KERNEL_VERSION}`,
        });
      } else {
        this.statuses.set(state.pluginId, { status: 'disabled' });
      }
    }

    this.publishViews();

    for (const pkg of this.validPackages.values()) {
      const state = this.states.get(pkg.manifest.id);
      if (!state?.enabled) continue;
      if (!isKernelCompatible(pkg.manifest, KERNEL_VERSION)) continue;
      try {
        await this.activatePackage(pkg);
      } catch (error) {
        const message = describeError(error);
        this.statuses.set(pkg.manifest.id, { status: 'error', error: message });
        await this.log('error', 'plugin.activation.failed', `插件 ${pkg.manifest.id} 激活失败：${message}`, {
          packageKey: pkg.packageKey,
        }, pkg.manifest.id);
        this.publishViews();
      }
    }

    this.initialized = true;
    this.publishContributions();
    this.publishViews();
  }

  private classifyPackage(discovered: DiscoveredPackage): void {
    const raw = discovered.rawManifest as Record<string, unknown> | null;
    const rawId = raw && typeof raw === 'object' && typeof raw.id === 'string' ? raw.id : null;
    const rawVersion = raw && typeof raw === 'object' && typeof raw.version === 'string' ? raw.version : null;
    try {
      const manifest = parseManifest(discovered.rawManifest);
      if (this.validPackages.has(manifest.id)) {
        this.invalidPackages.push({
          packageKey: discovered.packageKey,
          candidateId: manifest.id,
          version: manifest.version,
          error: `插件 id「${manifest.id}」与已有插件包重复`,
        });
        return;
      }
      this.validPackages.set(manifest.id, {
        packageKey: discovered.packageKey,
        manifest,
        load: discovered.load,
      });
    } catch (error) {
      this.invalidPackages.push({
        packageKey: discovered.packageKey,
        candidateId: rawId ?? `invalid-${discovered.packageKey}`,
        version: rawVersion,
        error: describeError(error),
      });
    }
  }

  isInitialized(): boolean {
    return this.initialized;
  }

  private publishViews(): void {
    const views: PluginViewEntry[] = [];

    for (const [pluginId, pkg] of this.validPackages) {
      const state = this.states.get(pluginId);
      if (!state) continue;
      const status = this.statuses.get(pluginId) ?? { status: 'disabled' as const };
      views.push({
        pluginId,
        enabled: state.enabled,
        grantedPermissions: state.grantedPermissions,
        installedVersion: state.installedVersion ?? pkg.manifest.version,
        manifest: pkg.manifest,
        updatedAt: state.updatedAt,
        status: status.status,
        error: status.error,
        packageKey: pkg.packageKey,
        source: 'bundled',
      });
    }

    for (const invalid of this.invalidPackages) {
      views.push({
        pluginId: invalid.candidateId,
        enabled: false,
        grantedPermissions: [],
        installedVersion: invalid.version,
        manifest: null,
        updatedAt: '',
        status: 'error',
        error: invalid.error,
        packageKey: invalid.packageKey,
        source: 'bundled',
        invalid: true,
      });
    }

    views.sort((a, b) => {
      const aName = a.manifest?.name ?? a.packageKey;
      const bName = b.manifest?.name ?? b.packageKey;
      return aName.localeCompare(bName, 'zh-CN');
    });
    useUiStore.getState().setPlugins(views);
  }

  private publishContributions(): void {
    const panels: RuntimePanel[] = [];
    const commands: RuntimePluginCommand[] = [];
    for (const entry of this.active.values()) {
      panels.push(...entry.panels);
      commands.push(...entry.commands);
    }
    panels.sort((a, b) => a.order - b.order || a.title.localeCompare(b.title, 'zh-CN'));
    commands.sort((a, b) => a.title.localeCompare(b.title, 'zh-CN'));
    useUiStore.getState().setPluginContributions(panels, commands);
  }

  private runCleanups(cleanups: Array<() => void>): void {
    for (const cleanup of [...cleanups].reverse()) {
      try {
        cleanup();
      } catch (error) {
        console.warn('[plugin-runtime] cleanup failed', describeError(error));
      }
    }
    cleanups.length = 0;
  }

  private async activatePackage(pkg: ValidPackage): Promise<void> {
    const manifest = pkg.manifest;
    this.statuses.set(manifest.id, { status: 'enabling' });

    const loaded = await pkg.load();
    const module = normalizeModule(loaded);
    const issues = verifyPluginExports(manifest, {
      panels: module.panels as Record<string, unknown> | undefined,
      commands: module.commands as Record<string, unknown> | undefined,
    });
    if (issues.length > 0) {
      throw new Error(`插件实现与清单不一致：${issues.join('；')}`);
    }

    const cleanups: Array<() => void> = [];
    const ctx = this.createContext(manifest, cleanups);

    const panels: RuntimePanel[] = (manifest.contributes.panels ?? []).map((panel) => ({
      pluginId: manifest.id,
      panelId: panel.id,
      key: `panel:${manifest.id}:${panel.id}`,
      title: panel.title,
      description: panel.description,
      icon: panel.icon,
      order: panel.order ?? 100,
      component: module.panels![panel.id]!,
    }));
    const commands: RuntimePluginCommand[] = (manifest.contributes.commands ?? []).map((command) => ({
      id: `plugin:${manifest.id}:${command.id}`,
      pluginId: manifest.id,
      commandId: command.id,
      title: command.title,
      description: command.description,
      keywords: command.keywords ?? [],
      icon: command.icon,
    }));

    const entry: ActiveEntry = {
      packageKey: pkg.packageKey,
      manifest,
      module,
      ctx,
      cleanups,
      panels,
      commands,
    };
    this.active.set(manifest.id, entry);

    try {
      const returned = await module.activate?.(ctx);
      if (typeof returned === 'function') cleanups.push(returned);
    } catch (error) {
      this.active.delete(manifest.id);
      this.runCleanups(cleanups);
      this.publishContributions();
      throw error;
    }

    this.statuses.set(manifest.id, { status: 'active' });
    this.publishContributions();
    void this.log('debug', 'plugin.activated', `插件已激活：${manifest.name}`, {
      pluginId: manifest.id,
      version: manifest.version,
      panels: panels.map((panel) => panel.panelId),
      commands: commands.map((command) => command.commandId),
    }, manifest.id);
  }

  private async deactivatePackage(pluginId: string): Promise<void> {
    const entry = this.active.get(pluginId);
    if (!entry) return;
    try {
      await entry.module.deactivate?.(entry.ctx);
    } catch (error) {
      console.warn('[plugin-runtime] deactivate hook failed', describeError(error));
    }
    this.runCleanups(entry.cleanups);
    this.active.delete(pluginId);
    this.examples.delete(pluginId);
    this.lastRandomPick.delete(pluginId);
    this.publishContributions();
  }

  /**
   * 宿主统一“随机实例”入口：从当前面板已注册的示例里随机挑一个并执行。
   * 连续点击会尽量避开上一条；结果只返回标题与提示，供宿主提示用户。
   */
  async runRandomExample(pluginId: string, owner: string): Promise<{ title: string; hint?: string }> {
    const map = this.examples.get(pluginId);
    if (!map) throw new BridgeError('not_found', '当前面板还没有注册随机实例');
    const scoped = map.get(owner);
    const pool = scoped && scoped.length > 0 ? scoped : Array.from(map.values()).find((list) => list.length > 0) ?? [];
    if (pool.length === 0) throw new BridgeError('not_found', '当前面板还没有注册随机实例');
    const last = this.lastRandomPick.get(pluginId);
    let candidates = pool;
    if (pool.length > 1) {
      const keyed = pool.map((example) => `${owner}:${example.id}`);
      const filtered = pool.filter((_, index) => keyed[index] !== last);
      if (filtered.length > 0) candidates = filtered;
    }
    const picked = candidates[Math.floor(Math.random() * candidates.length)];
    if (!picked) throw new BridgeError('not_found', '当前面板还没有注册随机实例');
    this.lastRandomPick.set(pluginId, `${owner}:${picked.id}`);
    await picked.apply();
    return { title: picked.title, hint: picked.hint };
  }

  /** 当前面板可用的示例标题，供宿主按钮给出一句提示。 */
  listExampleTitles(pluginId: string, owner: string): string[] {
    return (this.examples.get(pluginId)?.get(owner) ?? []).map((example) => example.title);
  }

  /** 已激活插件向 Agent Gateway 暴露的命令目录。 */
  listActiveCommands(): RuntimePluginCommand[] {
    return [...this.active.values()].flatMap((entry) => entry.commands);
  }

  private async deactivateAll(): Promise<void> {
    for (const pluginId of [...this.active.keys()]) {
      await this.deactivatePackage(pluginId);
    }
  }

  async enable(pluginId: string, grantedPermissions?: string[]): Promise<PluginState> {
    const pkg = this.validPackages.get(pluginId);
    const state = this.states.get(pluginId);
    if (!pkg || !state) throw new BridgeError('not_found', `未找到可启用的插件：${pluginId}`);
    const manifest = pkg.manifest;
    if (!isKernelCompatible(manifest, KERNEL_VERSION)) {
      throw new BridgeError('incompatible', `插件要求内核 ${manifest.kernel}，当前内核为 ${KERNEL_VERSION}`);
    }
    const granted = normalizeGranted(manifest, grantedPermissions ?? state.grantedPermissions);
    this.statuses.set(pluginId, { status: 'enabling' });
    this.publishViews();
    try {
      const updated = await getBackend().pluginSetEnabled(pluginId, true, granted);
      this.states.set(pluginId, updated);
      if (this.active.has(pluginId)) await this.deactivatePackage(pluginId);
      await this.activatePackage(pkg);
      this.publishViews();
      eventBus.emit('plugins:changed', undefined);
      return updated;
    } catch (error) {
      const message = describeError(error);
      this.statuses.set(pluginId, { status: 'error', error: message });
      await this.log('error', 'plugin.activation.failed', `插件 ${manifest.name} 启用失败：${message}`, { pluginId }, pluginId);
      this.publishViews();
      throw error;
    }
  }

  async disable(pluginId: string): Promise<PluginState> {
    const pkg = this.validPackages.get(pluginId);
    const state = this.states.get(pluginId);
    if (!pkg || !state) throw new BridgeError('not_found', `未找到可停用的插件：${pluginId}`);
    this.statuses.set(pluginId, { status: 'disabling' });
    this.publishViews();

    const panelKeys = new Set((this.active.get(pluginId)?.panels ?? []).map((panel) => panel.key));
    // 先取消该插件仍在排队 / 运行 / 等待重试的任务，再执行 deactivate 清理，确保停用后无遗留后台工作。
    const cancelledTasks = await taskManager.cancelForPlugin(pluginId);
    await this.deactivatePackage(pluginId);
    if (cancelledTasks > 0) {
      void this.log('info', 'plugin.tasks.cancelled', `插件停用，已取消 ${cancelledTasks} 个任务`, {
        pluginId,
        cancelled: cancelledTasks,
      }, pluginId);
    }

    try {
      const updated = await getBackend().pluginSetEnabled(pluginId, false);
      this.states.set(pluginId, updated);
      this.statuses.set(pluginId, { status: 'disabled' });
      if (panelKeys.has(useUiStore.getState().activeView)) {
        useUiStore.getState().setActiveView('overview');
      }
      this.publishViews();
      eventBus.emit('plugins:changed', undefined);
      return updated;
    } catch (error) {
      this.statuses.set(pluginId, { status: 'error', error: describeError(error) });
      this.publishViews();
      throw error;
    }
  }

  async setPermissions(pluginId: string, granted: string[]): Promise<PluginState> {
    const pkg = this.validPackages.get(pluginId);
    if (!pkg) throw new BridgeError('not_found', `未找到插件：${pluginId}`);
    const normalized = normalizeGranted(pkg.manifest, granted);
    const updated = await getBackend().pluginSetPermissions(pluginId, normalized);
    this.states.set(pluginId, updated);
    this.publishViews();
    return updated;
  }

  async reloadAll(): Promise<void> {
    await this.deactivateAll();
    await this.init();
    await this.log('info', 'plugin.runtime.reloaded', `插件运行时已重新加载，激活 ${this.active.size} 个插件`, {
      active: this.active.size,
    });
  }

  hasPermission(pluginId: string, permissionId: string): boolean {
    return this.states.get(pluginId)?.grantedPermissions.includes(permissionId) ?? false;
  }

  getContext(pluginId: string): PluginContext | undefined {
    return this.active.get(pluginId)?.ctx;
  }

  isActive(pluginId: string): boolean {
    return this.active.has(pluginId);
  }

  async runCommand(pluginId: string, commandId: string): Promise<void> {
    const entry = this.active.get(pluginId);
    if (!entry) throw new Error('插件当前未激活');
    const handler = entry.module.commands?.[commandId];
    if (typeof handler !== 'function') throw new Error('命令实现不存在');
    await handler(entry.ctx);
  }

  private async log(
    level: 'debug' | 'info' | 'warn' | 'error',
    event: string,
    message: string,
    detail?: JsonValue,
    pluginId?: string,
  ): Promise<void> {
    try {
      await getBackend().logAppend({
        level,
        source: pluginId ? `plugin:${pluginId}` : 'kernel.plugin-runtime',
        event,
        message,
        detail,
        pluginId: pluginId ?? null,
      });
    } catch {
      // 日志失败不应影响插件主流程。
    }
  }

  private createContext(manifest: PluginManifest, cleanups: Array<() => void>): PluginContext {
    const pluginId = manifest.id;
    const namespace = `plugin:${pluginId}`;
    const declaredCollections = new Set((manifest.contributes.data ?? []).map((item) => item.collection));
    const declaredPanels = new Set((manifest.contributes.panels ?? []).map((item) => item.id));
    const eventPrefix = `plugin:${pluginId}:`;
    const backend = getBackend.bind(null);
    const lifecycle = { active: true };
    cleanups.push(() => {
      lifecycle.active = false;
    });
    const assertActive = (): void => {
      if (!lifecycle.active) {
        throw new BridgeError('plugin_inactive', `插件「${manifest.name}」已停用，请重新启用后再操作`);
      }
    };

    const requirePermission = (permissionId: string): void => {
      if (!this.hasPermission(pluginId, permissionId)) {
        throw new BridgeError('permission_denied', `插件「${manifest.name}」尚未获得「${permissionId}」权限，请在插件中心授权`);
      }
    };

    const requireCollection = (collection: string): void => {
      if (typeof collection !== 'string' || !declaredCollections.has(collection)) {
        throw new BridgeError(
          'collection_not_declared',
          `集合「${String(collection)}」未在插件清单 contributes.data 中声明`,
        );
      }
    };

    const loggerFor = (level: 'debug' | 'info' | 'warn' | 'error') => (event: string, message: string, detail?: JsonValue) => {
      void this.log(level, event, message, detail, pluginId);
    };

    const ctx: PluginContext = {
      pluginId,
      manifest,
      kernelVersion: KERNEL_VERSION,
      hasPermission: (permissionId) => lifecycle.active && this.hasPermission(pluginId, permissionId),

      storage: {
        list: async (collection, options) => {
          assertActive();
          requirePermission('storage');
          requireCollection(collection);
          return backend().dataList({
            namespace,
            collection,
            search: options?.search,
            limit: options?.limit ?? 100,
            offset: options?.offset ?? 0,
          });
        },
        get: async (collection, id) => {
          assertActive();
          requirePermission('storage');
          requireCollection(collection);
          return backend().dataGet(namespace, collection, id);
        },
        put: async (collection, id, data): Promise<DataRecord> => {
          assertActive();
          requirePermission('storage');
          requireCollection(collection);
          return backend().dataPut(namespace, collection, id, data);
        },
        delete: async (collection, id): Promise<boolean> => {
          assertActive();
          requirePermission('storage');
          requireCollection(collection);
          return backend().dataDelete(namespace, collection, id);
        },
        clear: async (collection): Promise<number> => {
          assertActive();
          requirePermission('storage');
          requireCollection(collection);
          return backend().dataClearCollection(namespace, collection);
        },
      },

      tasks: {
        run: async (options) => {
          assertActive();
          requirePermission('tasks');
          if (!options || typeof options.handler !== 'function') {
            throw new BridgeError('validation_error', '任务必须提供 handler 函数');
          }
          return taskManager.run(pluginId, options.title, options.handler, {
            maxAttempts: options.maxAttempts,
            payload: options.payload,
          });
        },
        list: async (): Promise<Task[]> => {
          assertActive();
          requirePermission('tasks');
          const all = await backend().taskList(500);
          return all.filter((task) => task.pluginId === pluginId);
        },
        cancel: async (taskId) => {
          assertActive();
          requirePermission('tasks');
          const all = await backend().taskList(500);
          const owned = all.some((task) => task.id === taskId && task.pluginId === pluginId);
          if (!owned) throw new BridgeError('not_found', '任务不存在或不属于当前插件');
          await taskManager.cancel(taskId);
        },
      },

      events: {
        emit: (event, payload) => {
          assertActive();
          requirePermission('events');
          if (typeof event !== 'string' || !event.trim()) {
            throw new BridgeError('validation_error', '事件名不能为空');
          }
          eventBus.emit(`${eventPrefix}${event}`, payload);
        },
        on: (event, handler) => {
          assertActive();
          requirePermission('events');
          if (typeof event !== 'string' || !event.trim() || typeof handler !== 'function') {
            throw new BridgeError('validation_error', '事件订阅需要合法事件名与处理函数');
          }
          const unsubscribe = eventBus.on<JsonValue | undefined>(`${eventPrefix}${event}`, handler);
          cleanups.push(unsubscribe);
          return () => {
            unsubscribe();
            const index = cleanups.indexOf(unsubscribe);
            if (index >= 0) cleanups.splice(index, 1);
          };
        },
      },

      export: {
        save: async (request: ExportRequest): Promise<ExportResult> => {
          assertActive();
          requirePermission('export');
          const filename = normalizeFilename(request.filename, request.format);
          const encoding = request.encoding ?? 'utf8';
          return backend().exportsSave({ ...request, filename, encoding });
        },
        copy: async (text, options) => {
          assertActive();
          requirePermission('clipboard');
          const formatted = formatSmartCopy(text, options?.mode ?? 'plain');
          await backend().clipboardWriteText(formatted);
        },
      },

      notifications: {
        toast: (input) => {
          assertActive();
          toast({
            title: input.title,
            description: input.description,
            tone: input.tone ?? 'neutral',
            duration: input.duration,
          });
        },
      },

      logger: {
        debug: loggerFor('debug'),
        info: loggerFor('info'),
        warn: loggerFor('warn'),
        error: loggerFor('error'),
      },

      navigation: {
        openPanel: (panelId) => {
          assertActive();
          if (!declaredPanels.has(panelId)) {
            throw new BridgeError('not_found', `面板「${panelId}」未在插件清单中声明`);
          }
          useUiStore.getState().setActiveView(`panel:${pluginId}:${panelId}`);
        },
      },

      network: {
        secretStatus: async (): Promise<NetworkSecretStatus[]> => {
          assertActive();
          requirePermission('network');
          return backend().networkSecretStatus();
        },
        setSecret: async (provider: NetworkProvider, field: string, value: string) => {
          assertActive();
          requirePermission('network');
          if (provider !== 'fuyao' && provider !== 'ifind' && provider !== 'qeubee') throw new BridgeError('validation_error', '未知的数据提供方');
          if (typeof field !== 'string' || typeof value !== 'string') throw new BridgeError('validation_error', '凭据字段格式不正确');
          return backend().networkSecretSet(provider, field, value);
        },
        clearSecret: async (provider: NetworkProvider, field?: string) => {
          assertActive();
          requirePermission('network');
          if (provider !== 'fuyao' && provider !== 'ifind' && provider !== 'qeubee') throw new BridgeError('validation_error', '未知的数据提供方');
          return backend().networkSecretClear(provider, field);
        },
        request: async (request: NetworkRequest) => {
          assertActive();
          requirePermission('network');
          if (
            !request ||
            (request.provider !== 'fuyao' &&
              request.provider !== 'ifind' &&
              request.provider !== 'qeubee' &&
              request.provider !== 'chinabond' &&
              request.provider !== 'shch')
          ) {
            throw new BridgeError('validation_error', '未知的数据提供方');
          }
          if (request.provider === 'fuyao' && (!request.path || typeof request.path !== 'string')) {
            throw new BridgeError('validation_error', 'Fuyao 请求必须提供 path');
          }
          if (request.provider === 'ifind' && (!request.endpoint || typeof request.endpoint !== 'string')) {
            throw new BridgeError('validation_error', 'iFinD 请求必须提供 endpoint');
          }
          if (request.provider === 'qeubee' && (!request.endpoint || typeof request.endpoint !== 'string')) {
            throw new BridgeError('validation_error', 'QB MCP 请求必须提供动作 endpoint');
          }
          if ((request.provider === 'chinabond' || request.provider === 'shch') && (!request.endpoint || typeof request.endpoint !== 'string')) {
            throw new BridgeError('validation_error', '官方数据请求必须提供动作 endpoint');
          }
          return backend().networkRequest(request);
        },
      },

      examples: {
        register: (owner: string, examples: PluginExample[]) => {
          assertActive();
          if (typeof owner !== 'string' || !owner.trim()) throw new BridgeError('validation_error', '示例归属面板不能为空');
          if (!Array.isArray(examples)) throw new BridgeError('validation_error', '示例必须为数组');
          const list = examples.filter((example) => example && typeof example.id === 'string' && typeof example.title === 'string' && typeof example.apply === 'function');
          let map = this.examples.get(pluginId);
          if (!map) {
            map = new Map();
            this.examples.set(pluginId, map);
          }
          map.set(owner, list);
          return () => {
            const current = this.examples.get(pluginId);
            if (current && current.get(owner) === list) current.delete(owner);
          };
        },
      },
    };
    return ctx;
  }

  /** 供插件中心展示声明的权限。 */
  getDeclaredPermissions(pluginId: string): PluginPermissionDeclaration[] {
    const pkg = this.validPackages.get(pluginId);
    return pkg ? declaredPermissions(pkg.manifest) : [];
  }
}

export const pluginRuntime = new PluginRuntime();
