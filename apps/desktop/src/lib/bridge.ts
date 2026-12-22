import { invoke } from '@tauri-apps/api/core';
import { listen } from '@tauri-apps/api/event';
import { getCurrentWindow } from '@tauri-apps/api/window';
import type {
  BootstrapInfo,
  DataRecord,
  DataStats,
  ExportFile,
  InputItem,
  InputSummary,
  JsonValue,
  LogEntry,
  NetworkProvider,
  NetworkRequest,
  NetworkResponse,
  NetworkSecretStatus,
  PluginManifest,
  PluginState,
  Task,
  UpdateCheckResult,
  WindowSnapshot,
  CaptureInputRequest,
  ExportRequest,
} from '@workbench/sdk';
import { createMockBackend } from './mockBackend';

export class BridgeError extends Error {
  readonly code: string;

  constructor(code: string, message: string) {
    super(message);
    this.name = 'BridgeError';
    this.code = code;
  }
}

export function describeError(error: unknown): string {
  if (error instanceof BridgeError) return error.message;
  if (error instanceof Error) return error.message;
  if (typeof error === 'string') return error;
  if (error && typeof error === 'object') {
    const record = error as { message?: unknown; code?: unknown };
    if (typeof record.message === 'string') return record.message;
    try {
      return JSON.stringify(error);
    } catch {
      return '未知错误';
    }
  }
  return '未知错误';
}

export interface DataListQuery {
  namespace?: string;
  collection?: string;
  search?: string;
  limit?: number;
  offset?: number;
}

export interface LogListQuery {
  level?: string;
  search?: string;
  limit?: number;
  offset?: number;
}

export interface TaskCreateRequest {
  pluginId?: string | null;
  title: string;
  maxAttempts?: number;
  payload?: JsonValue;
}

export interface LogAppendRequest {
  level: string;
  source: string;
  event: string;
  message: string;
  detail?: JsonValue;
  pluginId?: string | null;
}

export interface Backend {
  readonly kind: 'tauri' | 'browser-preview';
  systemBootstrap(): Promise<BootstrapInfo>;

  windowSnapshot(): Promise<WindowSnapshot>;
  windowMinimize(): Promise<void>;
  windowToggleMaximize(): Promise<void>;
  windowClose(): Promise<void>;
  windowIsMaximized(): Promise<boolean>;
  onWindowResized(listener: () => void): Promise<() => void>;

  settingsGetAll(): Promise<Record<string, JsonValue>>;
  settingsSet(key: string, value: JsonValue): Promise<JsonValue>;

  pluginsSync(manifests: PluginManifest[]): Promise<PluginState[]>;
  pluginsList(): Promise<PluginState[]>;
  pluginSetEnabled(pluginId: string, enabled: boolean, grantedPermissions?: string[]): Promise<PluginState>;
  pluginSetPermissions(pluginId: string, grantedPermissions: string[]): Promise<PluginState>;

  /** 受控外网凭据状态：只返回字段是否已配置，不回传明文。 */
  networkSecretStatus(): Promise<NetworkSecretStatus[]>;
  networkSecretSet(provider: NetworkProvider, field: string, value: string): Promise<NetworkSecretStatus[]>;
  networkSecretClear(provider: NetworkProvider, field?: string): Promise<NetworkSecretStatus[]>;
  networkRequest(request: NetworkRequest): Promise<NetworkResponse>;

  dataPut(namespace: string, collection: string, id: string | null, data: JsonValue): Promise<DataRecord>;
  dataGet(namespace: string, collection: string, id: string): Promise<DataRecord | null>;
  dataList(query: DataListQuery): Promise<DataRecord[]>;
  dataDelete(namespace: string, collection: string, id: string): Promise<boolean>;
  dataClearCollection(namespace: string, collection: string): Promise<number>;
  dataStats(): Promise<DataStats>;

  inputsCapture(request: CaptureInputRequest): Promise<InputItem>;
  inputCaptureClipboard(): Promise<InputItem>;
  clipboardWriteText(text: string): Promise<void>;
  inputsList(limit?: number, offset?: number): Promise<InputSummary[]>;
  inputsGet(id: string): Promise<InputItem>;
  inputsDelete(id: string): Promise<boolean>;
  inputsClear(): Promise<number>;

  exportsSave(request: ExportRequest): Promise<ExportFile>;
  exportsList(): Promise<ExportFile[]>;

  taskCreate(request: TaskCreateRequest): Promise<Task>;
  taskClaim(id: string): Promise<Task>;
  taskProgress(id: string, progress: number, message?: string): Promise<Task>;
  taskComplete(id: string, result?: JsonValue | null): Promise<Task>;
  taskFail(id: string, error: string, retryable?: boolean): Promise<Task>;
  taskCancel(id: string): Promise<Task>;
  taskFinishCancel(id: string): Promise<Task>;
  taskRetry(id: string): Promise<Task>;
  taskRecoverStale(reason?: string): Promise<number>;
  taskList(limit?: number): Promise<Task[]>;
  taskClearFinished(): Promise<number>;

  logAppend(request: LogAppendRequest): Promise<LogEntry>;
  logList(query?: LogListQuery): Promise<LogEntry[]>;
  logClear(): Promise<number>;
  onLog(listener: (entry: LogEntry) => void): Promise<() => void>;

  updateCheck(currentVersion?: string): Promise<UpdateCheckResult>;
  onInputCaptured(listener: (item: InputItem) => void): Promise<() => void>;
}

function normalizeInvokeError(error: unknown): BridgeError {
  if (error && typeof error === 'object') {
    const record = error as { code?: unknown; message?: unknown };
    return new BridgeError(
      typeof record.code === 'string' ? record.code : 'backend_error',
      typeof record.message === 'string' ? record.message : describeError(error),
    );
  }
  return new BridgeError('backend_error', describeError(error));
}

async function call<T>(command: string, args?: Record<string, unknown>): Promise<T> {
  try {
    return await invoke<T>(command, args);
  } catch (error) {
    throw normalizeInvokeError(error);
  }
}

function createTauriBackend(): Backend {
  const currentWindow = () => getCurrentWindow();

  return {
    kind: 'tauri',
    systemBootstrap: () => call<BootstrapInfo>('system_bootstrap'),
    windowSnapshot: () => call<WindowSnapshot>('window_snapshot'),
    windowMinimize: async () => {
      await currentWindow().minimize();
    },
    windowToggleMaximize: async () => {
      await currentWindow().toggleMaximize();
    },
    windowClose: async () => {
      await currentWindow().close();
    },
    windowIsMaximized: () => currentWindow().isMaximized(),
    onWindowResized: async (listener) => {
      const unlisten = await currentWindow().onResized(() => listener());
      return () => {
        unlisten();
      };
    },

    settingsGetAll: () => call<Record<string, JsonValue>>('settings_get_all'),
    settingsSet: (key, value) => call<JsonValue>('settings_set', { key, value }),

    pluginsSync: (manifests) => call<PluginState[]>('plugins_sync', { manifests }),
    pluginsList: () => call<PluginState[]>('plugins_list'),
    pluginSetEnabled: (pluginId, enabled, grantedPermissions) =>
      call<PluginState>('plugin_set_enabled', {
        pluginId,
        enabled,
        grantedPermissions: grantedPermissions ?? null,
      }),
    pluginSetPermissions: (pluginId, grantedPermissions) =>
      call<PluginState>('plugin_set_permissions', { pluginId, grantedPermissions }),

    networkSecretStatus: () => call<NetworkSecretStatus[]>('network_secret_status'),
    networkSecretSet: (provider, field, value) =>
      call<NetworkSecretStatus[]>('network_secret_set', { provider, field, value }),
    networkSecretClear: (provider, field) =>
      call<NetworkSecretStatus[]>('network_secret_clear', { provider, field: field ?? null }),
    networkRequest: (request) => call<NetworkResponse>('network_request', { request }),

    dataPut: (namespace, collection, id, data) =>
      call<DataRecord>('data_put', { namespace, collection, id, data }),
    dataGet: (namespace, collection, id) => call<DataRecord | null>('data_get', { namespace, collection, id }),
    dataList: (query) =>
      call<DataRecord[]>('data_list', {
        namespace: query.namespace ?? null,
        collection: query.collection ?? null,
        search: query.search ?? null,
        limit: query.limit ?? null,
        offset: query.offset ?? null,
      }),
    dataDelete: (namespace, collection, id) => call<boolean>('data_delete', { namespace, collection, id }),
    dataClearCollection: (namespace, collection) =>
      call<number>('data_clear_collection', { namespace, collection }),
    dataStats: () => call<DataStats>('data_stats'),

    inputsCapture: (input) => call<InputItem>('inputs_capture', { input }),
    inputCaptureClipboard: () => call<InputItem>('input_capture_clipboard'),
    clipboardWriteText: (text) => call<void>('clipboard_write_text', { text }),
    inputsList: (limit, offset) => call<InputSummary[]>('inputs_list', { limit: limit ?? null, offset: offset ?? 0 }),
    inputsGet: (id) => call<InputItem>('inputs_get', { id }),
    inputsDelete: (id) => call<boolean>('inputs_delete', { id }),
    inputsClear: () => call<number>('inputs_clear'),

    exportsSave: (request) =>
      call<ExportFile>('exports_save', {
        filename: request.filename,
        format: request.format,
        content: request.content,
        encoding: request.encoding ?? 'utf8',
      }),
    exportsList: () => call<ExportFile[]>('exports_list'),

    taskCreate: (request) =>
      call<Task>('task_create', {
        pluginId: request.pluginId ?? null,
        title: request.title,
        maxAttempts: request.maxAttempts ?? null,
        payload: request.payload ?? null,
      }),
    taskClaim: (id) => call<Task>('task_claim', { id }),
    taskProgress: (id, progress, message) => call<Task>('task_progress', { id, progress, message: message ?? null }),
    taskComplete: (id, result) => call<Task>('task_complete', { id, result: result ?? null }),
    taskFail: (id, error, retryable) => call<Task>('task_fail', { id, error, retryable: retryable ?? true }),
    taskCancel: (id) => call<Task>('task_cancel', { id }),
    taskFinishCancel: (id) => call<Task>('task_finish_cancel', { id }),
    taskRetry: (id) => call<Task>('task_retry', { id }),
    taskRecoverStale: (reason) => call<number>('task_recover_stale', { reason: reason ?? null }),
    taskList: (limit) => call<Task[]>('task_list', { limit: limit ?? 200 }),
    taskClearFinished: () => call<number>('task_clear_finished'),

    logAppend: (request) =>
      call<LogEntry>('log_append', {
        level: request.level,
        source: request.source,
        event: request.event,
        message: request.message,
        detail: request.detail ?? null,
        pluginId: request.pluginId ?? null,
      }),
    logList: (query) =>
      call<LogEntry[]>('log_list', {
        level: query?.level ?? null,
        search: query?.search ?? null,
        limit: query?.limit ?? 200,
        offset: query?.offset ?? 0,
      }),
    logClear: () => call<number>('log_clear'),
    onLog: async (listener) => {
      const unlisten = await listen<LogEntry>('workbench://log', (event) => listener(event.payload));
      return () => {
        unlisten();
      };
    },

    updateCheck: (currentVersion) => call<UpdateCheckResult>('update_check', { currentVersion: currentVersion ?? null }),
    onInputCaptured: async (listener) => {
      const unlisten = await listen<InputItem>('workbench://input-captured', (event) => listener(event.payload));
      return () => {
        unlisten();
      };
    },
  };
}

function isTauriRuntime(): boolean {
  return typeof window !== 'undefined' && '__TAURI_INTERNALS__' in window;
}

let cached: Backend | null = null;

export function getBackend(): Backend {
  if (!cached) {
    cached = isTauriRuntime() ? createTauriBackend() : createMockBackend();
  }
  return cached;
}
