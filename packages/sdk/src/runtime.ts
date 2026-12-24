import type { ComponentType } from 'react';
import type {
  CaptureInputRequest,
  DataCollectionDeclaration,
  DataRecord,
  ExportFormat,
  InputItem,
  InputSummary,
  JsonObject,
  JsonValue,
  LogLevel,
  PluginManifest,
  Task,
  TaskStatus,
} from './contracts';

/* ────────────────────────────── 宿主服务接口 ────────────────────────────── */

export interface ToastInput {
  title: string;
  description?: string;
  tone?: 'neutral' | 'success' | 'warning' | 'danger';
  duration?: number;
}

export interface ExportRequest {
  /** 文件名（不含目录），由宿主统一规范化并追加冲突后缀 */
  filename: string;
  format: ExportFormat;
  content: string;
  /** utf8（默认）或 base64（用于 xlsx 等二进制内容） */
  encoding?: 'utf8' | 'base64';
}

export interface ExportResult {
  filename: string;
  path: string;
  format: string;
  bytes: number;
  createdAt: string;
}

export interface PluginStorageService {
  list(collection: string, options?: { limit?: number; offset?: number; search?: string }): Promise<DataRecord[]>;
  get(collection: string, id: string): Promise<DataRecord | null>;
  put(collection: string, id: string | null, data: JsonValue): Promise<DataRecord>;
  delete(collection: string, id: string): Promise<boolean>;
  clear(collection: string): Promise<number>;
}

export interface PluginTaskReport {
  (progress: number, message?: string): Promise<void>;
}

export interface PluginTaskHelpers {
  /** 从 1 开始的尝试次数 */
  attempt: number;
  maxAttempts: number;
  signal: AbortSignal;
  report: PluginTaskReport;
}

export interface PluginTaskOptions {
  title: string;
  /** 总尝试次数（含首次），1–5，默认 3 */
  maxAttempts?: number;
  payload?: JsonValue;
  handler: (helpers: PluginTaskHelpers) => Promise<JsonValue | void>;
}

export interface PluginTasksService {
  /** 提交后台任务并返回任务 ID */
  run(options: PluginTaskOptions): Promise<string>;
  list(): Promise<Task[]>;
  cancel(taskId: string): Promise<void>;
}

export interface PluginEventsService {
  emit(event: string, payload?: JsonValue): void;
  on(event: string, handler: (payload: JsonValue | undefined) => void): () => void;
}

export interface PluginExportService {
  save(request: ExportRequest): Promise<ExportResult>;
  /** 智能复制：规范化后的文本写入系统剪贴板 */
  copy(text: string, options?: { mode?: 'plain' | 'markdown' | 'single-line' | 'table' }): Promise<void>;
}

export interface PluginNotificationService {
  toast(input: ToastInput): void;
}

export interface PluginLogger {
  debug(event: string, message: string, detail?: JsonValue): void;
  info(event: string, message: string, detail?: JsonValue): void;
  warn(event: string, message: string, detail?: JsonValue): void;
  error(event: string, message: string, detail?: JsonValue): void;
}

export interface PluginNavigationService {
  /** 跳转到当前插件的某个已声明面板 */
  openPanel(panelId: string): void;
}

/* ────────────────────────────── 受控外网与示例 ────────────────────────────── */

export type NetworkProvider = 'fuyao' | 'ifind' | 'qeubee' | 'chinabond' | 'shch';

export interface NetworkSecretStatus {
  provider: NetworkProvider;
  /** 是否存在可用于请求的凭据。凭据值始终留在内核，不会下发到渲染层。 */
  configured: boolean;
  /** 按凭据字段列出是否已保存，例如 apiKey / refreshToken / accessToken */
  fields: Record<string, boolean>;
}

export interface NetworkRequest {
  provider: NetworkProvider;
  /** Fuyao REST 的 allowlist 路径（可携带查询串）。 */
  path?: string;
  /**
   * iFinD HTTP API 的函数名，例如 cmd_history_quotation；
   * 或 qeubee MCP 的连接动作：connect / list_tools / call_tool；
   * 或 chinabond / shch 白名单动作名（见 docs/plugin-contract.md）。
   */
  endpoint?: string;
  /** iFinD JSON 请求体；Fuyao 请求不需要。 */
  payload?: JsonObject;
}

export interface NetworkResponse {
  status: number;
  ok: boolean;
  /** 上游 JSON 响应；密钥、access_token 等敏感字段由内核剥离。 */
  body: JsonValue;
}

export interface PluginNetworkService {
  secretStatus(): Promise<NetworkSecretStatus[]>;
  setSecret(provider: NetworkProvider, field: string, value: string): Promise<NetworkSecretStatus[]>;
  clearSecret(provider: NetworkProvider, field?: string): Promise<NetworkSecretStatus[]>;
  request(request: NetworkRequest): Promise<NetworkResponse>;
}

/**
 * 插件可注册的“随机实例”。点击统一入口时，宿主随机挑选当前面板的一条示例并调用 apply，
 * 由插件把示例参数填入表单并实际执行一次（用于快速理解功能用法）。
 */
export interface PluginExample {
  id: string;
  title: string;
  hint?: string;
  apply: () => void | Promise<void>;
}

export interface PluginExamplesService {
  /** 为当前面板注册示例；返回的函数用于卸载时清理。同一 owner 再次注册会覆盖旧列表。 */
  register(owner: string, examples: PluginExample[]): () => void;
}

export interface PluginExportHelper {
  save(request: ExportRequest): Promise<ExportResult>;
  copy(text: string, options?: { mode?: 'plain' | 'markdown' | 'single-line' | 'table' }): Promise<void>;
}

/** 每个激活插件拿到的受限上下文；所有敏感能力都会按权限与清单声明校验。 */
export interface PluginContext {
  readonly pluginId: string;
  readonly manifest: PluginManifest;
  readonly kernelVersion: string;
  hasPermission(permissionId: string): boolean;
  readonly storage: PluginStorageService;
  readonly tasks: PluginTasksService;
  readonly events: PluginEventsService;
  readonly export: PluginExportService;
  readonly notifications: PluginNotificationService;
  readonly logger: PluginLogger;
  readonly navigation: PluginNavigationService;
  /** 需要清单声明 network 权限；外网域名与密钥注入由 Rust 内核统一处理。 */
  readonly network: PluginNetworkService;
  /** 为当前面板注册随机实例；宿主统一按钮会随机执行一条。 */
  readonly examples: PluginExamplesService;
}

export interface PanelProps {
  ctx: PluginContext;
}

export type PluginCommandHandler = (ctx: PluginContext) => void | Promise<void>;

export interface PluginModule {
  activate?: (ctx: PluginContext) => void | (() => void) | Promise<void | (() => void)>;
  deactivate?: (ctx: PluginContext) => void | Promise<void>;
  /** 键必须与清单 contributes.panels[].id 一致 */
  panels?: Record<string, ComponentType<PanelProps>>;
  /** 键必须与清单 contributes.commands[].id 一致 */
  commands?: Record<string, PluginCommandHandler>;
}

/** 插件默认导出包装：仅提供类型提示与冻结，不注入任何隐式能力。 */
export function definePlugin(module: PluginModule): PluginModule {
  return module;
}

/* ────────────────────────────── 宿主上下文之外的数据形状 ────────────────────────────── */

export interface PluginContributionLists {
  panels: Array<{ pluginId: string; panelId: string; key: string; title: string; description?: string; icon?: string; order: number }>;
  commands: Array<{ id: string; pluginId: string; commandId: string; title: string; description?: string; keywords: string[]; icon?: string }>;
  data: Array<DataCollectionDeclaration & { namespace: string; pluginId: string }>;
  exports: Array<{ pluginId: string; id: string; title: string; format: ExportFormat; description?: string }>;
}

export interface PluginLogInput {
  level: LogLevel;
  event: string;
  message: string;
  detail?: JsonValue | null;
  pluginId?: string | null;
}

export interface InputComposerState {
  kind: CaptureInputRequest['kind'];
  title: string;
  content: string;
  mime: string;
}

export interface TaskSummary {
  queued: number;
  running: number;
  retryWait: number;
  completed: number;
  failed: number;
  cancelled: number;
  total: number;
}

export type TaskFilter = 'all' | TaskStatus;
export type InputView = InputSummary;

export type PluginPermissionMap = Record<string, string[]>;

export type JsonRecord = Record<string, JsonValue>;

export type ClientMessage = { type: 'info' | 'success' | 'warning' | 'error'; title: string; description?: string };

export type InputCapturePayload = CaptureInputRequest;

export interface ClipboardSnapshot {
  text: string;
  capturedAt: string;
  item?: InputItem;
}
