/**
 * Workbench 公共契约。
 *
 * 这些类型是宿主（壳层 / Harness 内核）与插件之间的稳定协议。
 * 字段变更必须同步 apps/desktop/src/lib/bridge.ts 与 src-tauri 的序列化结构。
 */

export type JsonPrimitive = string | number | boolean | null;
export type JsonValue = JsonPrimitive | JsonValue[] | { [key: string]: JsonValue };
export type JsonObject = { [key: string]: JsonValue };

/* ────────────────────────────── 插件清单 ────────────────────────────── */

export interface PluginPermissionDeclaration {
  /** 权限标识，例如 storage / tasks / export / clipboard / events */
  id: string;
  /** 面向用户的名称 */
  title: string;
  /** 为什么需要这项权限 */
  description: string;
  /** 必需权限在启用时锁定勾选；可选权限可由用户关闭 */
  required?: boolean;
}

export type PanelArea = 'main';

export interface PanelDeclaration {
  /** 插件内唯一，最终面板键为 panel:<pluginId>:<id> */
  id: string;
  title: string;
  description?: string;
  /** 统一图标名，见 @workbench/ui 的 icon 注册表 */
  icon?: string;
  area?: PanelArea;
  order?: number;
}

export interface CommandDeclaration {
  id: string;
  title: string;
  description?: string;
  keywords?: string[];
  icon?: string;
}

export interface DataCollectionDeclaration {
  /** 集合名，插件只能访问自己声明的集合 */
  collection: string;
  title: string;
  description?: string;
  /** 字段约定（JSON Schema 子集），用于文档与数据浏览器展示 */
  schema?: JsonObject;
}

export type ExportFormat = 'md' | 'csv' | 'tsv' | 'json' | 'xlsx' | 'xls' | 'pdf' | 'doc' | 'docx' | 'zip' | 'txt' | 'html';

export interface ExportDeclaration {
  id: string;
  title: string;
  format: ExportFormat;
  description?: string;
}

export interface PluginContributions {
  panels?: PanelDeclaration[];
  commands?: CommandDeclaration[];
  data?: DataCollectionDeclaration[];
  exports?: ExportDeclaration[];
}

export interface PluginManifest {
  /** 反向域名式标识，例如 workbench.lab */
  id: string;
  name: string;
  version: string;
  author: string;
  description: string;
  icon?: string;
  /** semver range，例如 >=0.2.0 <0.3.0 */
  kernel: string;
  /** v0.1 约定入口文件名固定为 index.tsx */
  entry: string;
  permissions: PluginPermissionDeclaration[];
  contributes: PluginContributions;
  homepage?: string;
}

/* ────────────────────────────── 运行时数据模型 ────────────────────────────── */

export interface PluginState {
  pluginId: string;
  enabled: boolean;
  grantedPermissions: string[];
  installedVersion: string | null;
  manifest: PluginManifest | null;
  updatedAt: string;
}

export type PluginRuntimeStatus =
  | 'disabled'
  | 'enabling'
  | 'active'
  | 'disabling'
  | 'error'
  | 'incompatible';

export interface PluginView extends PluginState {
  status: PluginRuntimeStatus;
  error?: string;
}

export interface DataRecord {
  namespace: string;
  collection: string;
  id: string;
  data: JsonValue;
  createdAt: string;
  updatedAt: string;
  revision: number;
}

export interface CollectionStat {
  namespace: string;
  collection: string;
  count: number;
  bytes: number;
  updatedAt: string | null;
}

export interface DataStats {
  /** SQLite 运行时库字节数（设置、插件状态、任务、日志）；不含长期业务数据。 */
  dbBytes: number;
  /** 长期数据文件字节数（records JSON 与 inbox JSON）。 */
  filesBytes: number;
  totalRecords: number;
  totalInputs: number;
  totalTasks: number;
  totalLogs: number;
  schemaVersion: number;
  collections: CollectionStat[];
}

export type InputKind = 'text' | 'file' | 'clipboard';
export type InputSource = 'manual' | 'clipboard' | 'file' | 'plugin';

export interface InputSummary {
  id: string;
  kind: InputKind;
  source: InputSource;
  title: string;
  mime: string;
  preview: string;
  size: number;
  metadata: JsonObject;
  createdAt: string;
  consumedAt: string | null;
}

export interface InputItem {
  id: string;
  kind: InputKind;
  source: InputSource;
  title: string;
  mime: string;
  content: string;
  size: number;
  metadata: JsonObject;
  createdAt: string;
  consumedAt: string | null;
}

export interface CaptureInputRequest {
  kind: InputKind;
  source: InputSource;
  title: string;
  mime?: string;
  content: string;
  metadata?: JsonObject;
}

export type TaskStatus =
  | 'queued'
  | 'running'
  | 'retry_wait'
  | 'completed'
  | 'failed'
  | 'cancelled';

export interface Task {
  id: string;
  pluginId: string | null;
  title: string;
  status: TaskStatus;
  progress: number;
  message: string;
  error: string | null;
  attempts: number;
  maxAttempts: number;
  payload: JsonValue | null;
  result: JsonValue | null;
  cancelRequested: boolean;
  nextRetryAt: string | null;
  createdAt: string;
  updatedAt: string;
  finishedAt: string | null;
}

export type LogLevel = 'debug' | 'info' | 'warn' | 'error';

export interface LogEntry {
  id: number;
  ts: string;
  level: LogLevel;
  source: string;
  event: string;
  message: string;
  detail: JsonValue | null;
  pluginId: string | null;
}

export interface ExportFile {
  filename: string;
  path: string;
  format: string;
  bytes: number;
  createdAt: string;
}

export interface UpdateCheckResult {
  status: 'up_to_date' | 'update_available' | 'unconfigured' | 'error';
  currentVersion: string;
  latestVersion: string | null;
  url: string | null;
  source: string | null;
  message: string;
  checkedAt: string;
  feedsConfigured: number;
  notes?: string | null;
}

export interface WindowSnapshot {
  maximized: boolean;
  fullscreen: boolean;
  focused: boolean;
}

export interface BootstrapInfo {
  appName: string;
  appVersion: string;
  kernelVersion: string;
  schemaVersion: number;
  platform: string;
  arch: string;
  runtime: 'tauri' | 'browser-preview';
  dataDir: string;
  dbPath: string;
  /** 长期数据记录目录：<records>/<namespace>/<collection>/<id>.json */
  recordsDir: string;
  /** 输入收件箱文件目录：<inbox>/<id>.json */
  inboxDir: string;
  exportsDir: string;
  pluginsDir: string;
  dbBytes: number;
  startedAt: string;
}
