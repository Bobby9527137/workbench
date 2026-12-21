import type {
  BootstrapInfo,
  CaptureInputRequest,
  DataRecord,
  DataStats,
  ExportFile,
  ExportRequest,
  InputItem,
  InputSummary,
  JsonValue,
  LogEntry,
  PluginManifest,
  PluginState,
  Task,
  UpdateCheckResult,
  WindowSnapshot,
} from '@workbench/sdk';
import { normalizeFilename } from '@workbench/sdk';
import type { Backend, DataListQuery, LogAppendRequest, LogListQuery, TaskCreateRequest } from './bridge';
import { BridgeError } from './bridge';

const STORAGE_KEY = 'workbench.preview.v1';
const MAX_INPUT_BYTES = 2 * 1024 * 1024;

interface MockPluginRecord {
  enabled: boolean;
  grantedPermissions: string[];
  installedVersion: string | null;
  manifest: PluginManifest | null;
  updatedAt: string;
}

interface MockDb {
  settings: Record<string, JsonValue>;
  plugins: Record<string, MockPluginRecord>;
  records: DataRecord[];
  inputs: Array<InputItem & { contentHash: string }>;
  tasks: Task[];
  logs: LogEntry[];
  exports: ExportFile[];
  nextLogId: number;
  startedAt: string;
}

function nowIso(): string {
  return new Date().toISOString();
}

function plusSeconds(seconds: number): string {
  return new Date(Date.now() + seconds * 1000).toISOString();
}

function clone<T>(value: T): T {
  return JSON.parse(JSON.stringify(value)) as T;
}

let fallbackDb: MockDb | null = null;

function freshDb(): MockDb {
  return {
    settings: {},
    plugins: {},
    records: [],
    inputs: [],
    tasks: [],
    logs: [],
    exports: [],
    nextLogId: 1,
    startedAt: nowIso(),
  };
}

function loadDb(): MockDb {
  try {
    const raw = localStorage.getItem(STORAGE_KEY);
    if (raw) {
      const parsed = JSON.parse(raw) as MockDb;
      if (parsed && typeof parsed === 'object' && Array.isArray(parsed.records)) return parsed;
    }
  } catch {
    // 忽略损坏的预览存储，使用全新内存状态。
  }
  return fallbackDb ?? freshDb();
}

let db: MockDb = loadDb();

function persist(): void {
  fallbackDb = db;
  try {
    localStorage.setItem(STORAGE_KEY, JSON.stringify(db));
  } catch {
    // 浏览器禁用 localStorage 时退回内存态。
  }
}

function newId(prefix: string): string {
  const raw =
    typeof crypto !== 'undefined' && 'randomUUID' in crypto
      ? crypto.randomUUID().replace(/-/g, '')
      : Math.random().toString(36).slice(2) + Date.now().toString(36);
  return `${prefix}_${raw.slice(0, 16)}`;
}

function fail(code: string, message: string): never {
  throw new BridgeError(code, message);
}

function fingerprint(text: string): string {
  let hash = 0xcbf29ce484222325n;
  const prime = 0x100000001b3n;
  const mask = 0xffffffffffffffffn;
  for (const byte of new TextEncoder().encode(text)) {
    hash ^= BigInt(byte);
    hash = (hash * prime) & mask;
  }
  return hash.toString(16).padStart(16, '0');
}

function requireIdentifier(kind: string, value: string): void {
  if (!value || value.length > 96 || !/^[A-Za-z0-9][A-Za-z0-9_.:-]*$/.test(value)) {
    fail('validation_error', `${kind} 只能包含字母、数字与 _ - . :，且以字母或数字开头`);
  }
}

function previewOf(content: string): string {
  const collapsed = content.split(/\s+/).filter(Boolean).join(' ');
  return collapsed.length > 240 ? `${collapsed.slice(0, 240)}…` : collapsed;
}

function toSummary(input: InputItem & { contentHash: string }): InputSummary {
  return {
    id: input.id,
    kind: input.kind,
    source: input.source,
    title: input.title,
    mime: input.mime,
    preview: previewOf(input.content),
    size: input.size,
    metadata: clone(input.metadata),
    createdAt: input.createdAt,
    consumedAt: input.consumedAt,
  };
}

function publicInput(input: InputItem & { contentHash?: string }): InputItem {
  const { contentHash: _ignored, ...rest } = input;
  return clone(rest);
}

function appendLog(request: LogAppendRequest): LogEntry {
  const entry: LogEntry = {
    id: db.nextLogId++,
    ts: nowIso(),
    level: ['debug', 'info', 'warn', 'error'].includes(request.level) ? (request.level as LogEntry['level']) : 'info',
    source: request.source,
    event: request.event,
    message: request.message,
    detail: request.detail ?? null,
    pluginId: request.pluginId ?? null,
  };
  db.logs.unshift(entry);
  if (db.logs.length > 2000) db.logs.length = 2000;
  return entry;
}

function pluginState(pluginId: string): PluginState {
  const record = db.plugins[pluginId] ?? fail('not_found', `未找到插件状态：${pluginId}`);
  return {
    pluginId,
    enabled: record.enabled,
    grantedPermissions: [...record.grantedPermissions],
    installedVersion: record.installedVersion,
    manifest: record.manifest ? clone(record.manifest) : null,
    updatedAt: record.updatedAt,
  };
}

function getTask(id: string): Task {
  return db.tasks.find((task) => task.id === id) ?? fail('not_found', `任务不存在：${id}`);
}

function replaceTask(next: Task): Task {
  const index = db.tasks.findIndex((task) => task.id === next.id);
  if (index >= 0) db.tasks[index] = next;
  persist();
  return clone(next);
}

async function writeClipboard(text: string): Promise<void> {
  try {
    if (navigator.clipboard?.writeText) {
      await navigator.clipboard.writeText(text);
      return;
    }
  } catch {
    // 继续尝试兼容回退。
  }
  try {
    const area = document.createElement('textarea');
    area.value = text;
    area.setAttribute('readonly', 'true');
    area.style.position = 'fixed';
    area.style.opacity = '0';
    document.body.appendChild(area);
    area.select();
    const ok = document.execCommand('copy');
    document.body.removeChild(area);
    if (ok) return;
  } catch {
    // 继续抛出统一错误。
  }
  fail('clipboard_unavailable', '当前浏览器环境不允许写入剪贴板');
}

async function readClipboard(): Promise<string> {
  try {
    return await navigator.clipboard.readText();
  } catch {
    fail('clipboard_unavailable', '浏览器预览无法直接读取剪贴板，请手动粘贴到输入框');
  }
}

function downloadInBrowser(filename: string, bytes: Uint8Array, mime: string): void {
  try {
    const blob = new Blob([bytes as unknown as BlobPart], { type: mime });
    const url = URL.createObjectURL(blob);
    const anchor = document.createElement('a');
    anchor.href = url;
    anchor.download = filename;
    anchor.style.display = 'none';
    document.body.appendChild(anchor);
    anchor.click();
    document.body.removeChild(anchor);
    window.setTimeout(() => URL.revokeObjectURL(url), 1500);
  } catch {
    // 下载被环境阻止不影响导出记录写入预览状态。
  }
}

function mimeFor(format: string): string {
  switch (format) {
    case 'md':
      return 'text/markdown';
    case 'csv':
      return 'text/csv';
    case 'json':
      return 'application/json';
    case 'xlsx':
      return 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet';
    case 'html':
      return 'text/html';
    default:
      return 'text/plain';
  }
}

export function createMockBackend(): Backend {
  if (!db.startedAt) db = freshDb();
  if (!db.logs.some((entry) => entry.event === 'preview.started')) {
    appendLog({
      level: 'info',
      source: 'kernel.preview',
      event: 'preview.started',
      message: '浏览器预览后端已启动（localStorage 模拟长期文件与运行时库，不代表桌面 SQLite 状态）',
    });
    persist();
  }

  return {
    kind: 'browser-preview',

    async systemBootstrap(): Promise<BootstrapInfo> {
      persist();
      const runtimeBytes = new Blob([
        JSON.stringify({ settings: db.settings, plugins: db.plugins, tasks: db.tasks, logs: db.logs }),
      ]).size;
      return {
        appName: 'Workbench',
        appVersion: '0.1.0',
        kernelVersion: '0.1.0',
        schemaVersion: 2,
        platform: 'browser',
        arch: 'web',
        runtime: 'browser-preview',
        dataDir: '浏览器预览存储（localStorage）',
        dbPath: '模拟运行时库（非 SQLite）',
        recordsDir: '模拟长期文件 / records（localStorage）',
        inboxDir: '模拟长期文件 / inbox（localStorage）',
        exportsDir: '浏览器下载目录',
        pluginsDir: '/plugins',
        dbBytes: runtimeBytes,
        startedAt: db.startedAt,
      };
    },

    async windowSnapshot(): Promise<WindowSnapshot> {
      return { maximized: false, fullscreen: false, focused: true };
    },
    async windowMinimize() {},
    async windowToggleMaximize() {},
    async windowClose() {},
    async windowIsMaximized() {
      return false;
    },
    async onWindowResized() {
      return () => undefined;
    },

    async settingsGetAll() {
      return clone(db.settings);
    },
    async settingsSet(key, value) {
      requireIdentifier('设置键', key);
      db.settings[key] = clone(value);
      persist();
      return clone(value);
    },

    async pluginsSync(manifests: PluginManifest[]) {
      const now = nowIso();
      for (const manifest of manifests) {
        requireIdentifier('插件 id', manifest.id);
        const existing = db.plugins[manifest.id];
        db.plugins[manifest.id] = {
          enabled: existing?.enabled ?? false,
          grantedPermissions: existing?.grantedPermissions ?? [],
          installedVersion: manifest.version,
          manifest: clone(manifest),
          updatedAt: now,
        };
      }
      persist();
      return db.plugins ? Object.keys(db.plugins).sort().map(pluginState) : [];
    },
    async pluginsList() {
      return Object.keys(db.plugins).sort().map(pluginState);
    },
    async pluginSetEnabled(pluginId, enabled, grantedPermissions) {
      const existing = db.plugins[pluginId] ?? fail('not_found', `未找到插件状态：${pluginId}`);
      const granted = Array.from(new Set(grantedPermissions ?? existing.grantedPermissions)).sort();
      db.plugins[pluginId] = { ...existing, enabled, grantedPermissions: granted, updatedAt: nowIso() };
      appendLog({
        level: 'info',
        source: 'kernel.plugins',
        event: enabled ? 'plugin.enabled' : 'plugin.disabled',
        message: `插件 ${pluginId} 已${enabled ? '启用' : '停用'}`,
        pluginId,
        detail: { pluginId, enabled, grantedPermissions: granted },
      });
      persist();
      return pluginState(pluginId);
    },
    async pluginSetPermissions(pluginId, grantedPermissions) {
      const existing = db.plugins[pluginId] ?? fail('not_found', `未找到插件状态：${pluginId}`);
      const granted = Array.from(new Set(grantedPermissions)).sort();
      db.plugins[pluginId] = {
        ...existing,
        grantedPermissions: granted,
        updatedAt: nowIso(),
      };
      appendLog({
        level: 'info',
        source: 'kernel.plugins',
        event: 'plugin.permissions.updated',
        message: `插件 ${pluginId} 的权限配置已更新`,
        pluginId,
        detail: { pluginId, grantedPermissions: granted },
      });
      persist();
      return pluginState(pluginId);
    },

    async dataPut(namespace, collection, id, data) {
      requireIdentifier('命名空间', namespace);
      requireIdentifier('集合名', collection);
      const recordId = id ?? newId('rec');
      requireIdentifier('记录 id', recordId);
      const now = nowIso();
      const existing = db.records.find(
        (record) => record.namespace === namespace && record.collection === collection && record.id === recordId,
      );
      const next: DataRecord = existing
        ? {
            ...existing,
            data: clone(data),
            updatedAt: now,
            revision: existing.revision + 1,
          }
        : {
            namespace,
            collection,
            id: recordId,
            data: clone(data),
            createdAt: now,
            updatedAt: now,
            revision: 1,
          };
      db.records = [next, ...db.records.filter((record) => record !== existing)];
      appendLog({
        level: 'debug',
        source: 'kernel.storage',
        event: 'data.record.updated',
        message: `数据记录已写入 ${namespace}/${collection} · ${recordId}`,
        detail: { namespace, collection, id: recordId, revision: next.revision },
      });
      persist();
      return clone(next);
    },
    async dataGet(namespace, collection, id) {
      const found = db.records.find(
        (record) => record.namespace === namespace && record.collection === collection && record.id === id,
      );
      return found ? clone(found) : null;
    },
    async dataList(query: DataListQuery) {
      let rows = [...db.records];
      if (query.namespace) rows = rows.filter((record) => record.namespace === query.namespace);
      if (query.collection) rows = rows.filter((record) => record.collection === query.collection);
      const search = query.search?.trim().toLowerCase();
      if (search) {
        rows = rows.filter(
          (record) => record.id.toLowerCase().includes(search) || JSON.stringify(record.data).toLowerCase().includes(search),
        );
      }
      rows.sort((a, b) => b.updatedAt.localeCompare(a.updatedAt) || a.id.localeCompare(b.id));
      const offset = query.offset ?? 0;
      return clone(rows.slice(offset, offset + (query.limit ?? 100)));
    },
    async dataDelete(namespace, collection, id) {
      const before = db.records.length;
      db.records = db.records.filter(
        (record) => !(record.namespace === namespace && record.collection === collection && record.id === id),
      );
      if (db.records.length !== before) {
        appendLog({
          level: 'info',
          source: 'kernel.storage',
          event: 'data.record.deleted',
          message: `已删除数据记录 ${namespace}/${collection} · ${id}`,
          detail: { namespace, collection, id },
        });
      }
      persist();
      return db.records.length !== before;
    },
    async dataClearCollection(namespace, collection) {
      const before = db.records.length;
      db.records = db.records.filter(
        (record) => !(record.namespace === namespace && record.collection === collection),
      );
      const removed = before - db.records.length;
      if (removed > 0) {
        appendLog({
          level: 'warn',
          source: 'kernel.storage',
          event: 'data.collection.cleared',
          message: `已清空集合 ${namespace}/${collection}（${removed} 条）`,
          detail: { namespace, collection, removed },
        });
      }
      persist();
      return removed;
    },
    async dataStats(): Promise<DataStats> {
      const groups = new Map<string, DataStats['collections'][number]>();
      for (const record of db.records) {
        const key = `${record.namespace}\u0000${record.collection}`;
        const existing = groups.get(key);
        const bytes = JSON.stringify(record.data).length;
        if (existing) {
          existing.count += 1;
          existing.bytes += bytes;
          if (!existing.updatedAt || record.updatedAt > existing.updatedAt) existing.updatedAt = record.updatedAt;
        } else {
          groups.set(key, {
            namespace: record.namespace,
            collection: record.collection,
            count: 1,
            bytes,
            updatedAt: record.updatedAt,
          });
        }
      }
      const runtimeBytes = new Blob([
        JSON.stringify({ settings: db.settings, plugins: db.plugins, tasks: db.tasks, logs: db.logs }),
      ]).size;
      const filesBytes = new Blob([JSON.stringify({ records: db.records, inputs: db.inputs })]).size;
      return {
        dbBytes: runtimeBytes,
        filesBytes,
        totalRecords: db.records.length,
        totalInputs: db.inputs.length,
        totalTasks: db.tasks.length,
        totalLogs: db.logs.length,
        schemaVersion: 2,
        collections: [...groups.values()].sort(
          (a, b) => a.namespace.localeCompare(b.namespace) || a.collection.localeCompare(b.collection),
        ),
      };
    },

    async inputsCapture(request: CaptureInputRequest) {
      if (!['text', 'file', 'clipboard'].includes(request.kind)) fail('validation_error', '输入类型不受支持');
      if (!['manual', 'clipboard', 'file', 'plugin'].includes(request.source)) fail('validation_error', '输入来源不受支持');
      if (request.content.length > MAX_INPUT_BYTES) fail('validation_error', '输入内容超过 2 MB 上限');
      if (request.kind !== 'file' && !request.content.trim()) fail('validation_error', '输入内容不能为空');
      const metadata = request.metadata && typeof request.metadata === 'object' ? clone(request.metadata) : {};
      const metaSize = typeof metadata.size === 'number' ? metadata.size : undefined;
      const item: InputItem & { contentHash: string } = {
        id: newId('inp'),
        kind: request.kind,
        source: request.source,
        title: request.title.trim().slice(0, 140) || '未命名输入',
        mime: request.mime?.trim() || 'text/plain',
        content: request.content,
        size: metaSize ?? new TextEncoder().encode(request.content).length,
        metadata,
        createdAt: nowIso(),
        consumedAt: null,
        contentHash: fingerprint(request.content),
      };
      db.inputs.unshift(item);
      appendLog({
        level: 'info',
        source: 'kernel.input',
        event: 'input.captured',
        message: `输入已进入收件箱：${item.title}`,
        detail: { inputId: item.id, source: item.source, kind: item.kind, size: item.size },
      });
      persist();
      return publicInput(item);
    },
    async inputCaptureClipboard() {
      const text = await readClipboard();
      if (!text.trim()) fail('validation_error', '剪贴板中没有可捕获的文本');
      const fp = fingerprint(text);
      const cutoff = Date.now() - 60_000;
      const existing = db.inputs.find(
        (item) => item.kind === 'clipboard' && item.contentHash === fp && new Date(item.createdAt).getTime() >= cutoff,
      );
      if (existing) return publicInput(existing);
      const firstLine = text.split(/\r?\n/).map((line) => line.trim()).find(Boolean) ?? '剪贴板文本';
      return this.inputsCapture({
        kind: 'clipboard',
        source: 'clipboard',
        title: firstLine.slice(0, 48),
        mime: 'text/plain',
        content: text,
        metadata: { chars: [...text].length, hash: fp },
      });
    },
    async clipboardWriteText(text) {
      if (text.length > MAX_INPUT_BYTES) fail('validation_error', '待复制文本超过 2 MB 上限');
      await writeClipboard(text);
    },
    async inputsList(limit = 100, offset = 0) {
      return db.inputs.slice(offset, offset + limit).map(toSummary);
    },
    async inputsGet(id) {
      const item = db.inputs.find((entry) => entry.id === id) ?? fail('not_found', '该输入项不存在或已被删除');
      return publicInput(item);
    },
    async inputsDelete(id) {
      const before = db.inputs.length;
      db.inputs = db.inputs.filter((item) => item.id !== id);
      persist();
      return db.inputs.length !== before;
    },
    async inputsClear() {
      const removed = db.inputs.length;
      db.inputs = [];
      if (removed > 0) {
        appendLog({
          level: 'info',
          source: 'kernel.input',
          event: 'inputs.cleared',
          message: `已清空输入收件箱（${removed} 条）`,
          detail: { removed },
        });
      }
      persist();
      return removed;
    },

    async exportsSave(request: ExportRequest) {
      const formatMap: Record<string, string> = {
        md: 'md',
        csv: 'csv',
        tsv: 'tsv',
        json: 'json',
        xlsx: 'xlsx',
        txt: 'txt',
        html: 'html',
      };
      const format = formatMap[request.format];
      if (!format) fail('validation_error', '不支持的导出格式');
      const encoding = request.encoding ?? 'utf8';
      let bytes: Uint8Array;
      if (encoding === 'base64') {
        try {
          const binary = atob(request.content.trim());
          bytes = Uint8Array.from(binary, (char) => char.charCodeAt(0));
        } catch {
          fail('validation_error', '导出内容不是合法的 base64 数据');
        }
      } else if (encoding === 'utf8') {
        bytes = new TextEncoder().encode(request.content);
      } else {
        fail('validation_error', `不支持的导出编码：${encoding}`);
      }
      if (bytes.length > 25 * 1024 * 1024) fail('validation_error', '导出文件超过 25 MB 上限');
      let filename = normalizeFilename(request.filename, format);
      const stem = filename.slice(0, filename.length - format.length - 1);
      let counter = 2;
      while (db.exports.some((file) => file.filename === filename)) {
        filename = `${stem}-${counter++}.${format}`;
      }
      downloadInBrowser(filename, bytes, mimeFor(format));
      const file: ExportFile = {
        filename,
        path: `浏览器下载/${filename}`,
        format,
        bytes: bytes.length,
        createdAt: nowIso(),
      };
      db.exports.unshift(file);
      appendLog({
        level: 'info',
        source: 'kernel.exports',
        event: 'export.saved',
        message: `已导出 ${filename}（${bytes.length} 字节）`,
        detail: { filename, format, bytes: bytes.length, path: file.path },
      });
      persist();
      return clone(file);
    },
    async exportsList() {
      return clone(db.exports);
    },

    async taskCreate(request: TaskCreateRequest) {
      const title = request.title.trim();
      if (!title) fail('validation_error', '任务标题不能为空');
      const now = nowIso();
      const task: Task = {
        id: newId('task'),
        pluginId: request.pluginId ?? null,
        title,
        status: 'queued',
        progress: 0,
        message: '等待执行',
        error: null,
        attempts: 0,
        maxAttempts: Math.max(1, Math.min(5, request.maxAttempts ?? 3)),
        payload: request.payload ?? null,
        result: null,
        cancelRequested: false,
        nextRetryAt: null,
        createdAt: now,
        updatedAt: now,
        finishedAt: null,
      };
      db.tasks.unshift(task);
      appendLog({
        level: 'debug',
        source: 'kernel.tasks',
        event: 'task.created',
        message: `任务已入队：${task.title}`,
        pluginId: task.pluginId,
        detail: { taskId: task.id, pluginId: task.pluginId, maxAttempts: task.maxAttempts },
      });
      persist();
      return clone(task);
    },
    async taskClaim(id) {
      const task = getTask(id);
      if (task.cancelRequested) return clone(task);
      const due = task.status === 'queued' || (task.status === 'retry_wait' && (task.nextRetryAt ?? '') <= nowIso());
      if (!due) return clone(task);
      return replaceTask({
        ...task,
        status: 'running',
        attempts: task.attempts + 1,
        error: null,
        nextRetryAt: null,
        message: '正在执行',
        updatedAt: nowIso(),
      });
    },
    async taskProgress(id, progress, message) {
      const task = getTask(id);
      if (task.status !== 'running') return clone(task);
      return replaceTask({
        ...task,
        progress: Number.isFinite(progress) ? Math.max(0, Math.min(1, progress)) : 0,
        message: message?.trim() || task.message,
        updatedAt: nowIso(),
      });
    },
    async taskComplete(id, result) {
      const task = getTask(id);
      if (task.status !== 'running') fail('conflict', `任务当前状态为 ${task.status}，无法完成`);
      const now = nowIso();
      const completed = replaceTask({
        ...task,
        status: 'completed',
        progress: 1,
        message: '已完成',
        error: null,
        result: result ?? null,
        cancelRequested: false,
        nextRetryAt: null,
        updatedAt: now,
        finishedAt: now,
      });
      appendLog({
        level: 'info',
        source: 'kernel.tasks',
        event: 'task.completed',
        message: `任务完成：${task.title}`,
        pluginId: task.pluginId,
        detail: { taskId: task.id, attempts: task.attempts },
      });
      persist();
      return completed;
    },
    async taskFail(id, error, retryable = true) {
      const task = getTask(id);
      if (task.status !== 'running') fail('conflict', `任务当前状态为 ${task.status}，无法记录失败`);
      const now = nowIso();
      const text = error.trim() || '未知错误';
      if (task.cancelRequested) {
        const cancelled = replaceTask({
          ...task,
          status: 'cancelled',
          message: '已取消',
          error: text,
          nextRetryAt: null,
          updatedAt: now,
          finishedAt: now,
        });
        appendLog({
          level: 'info',
          source: 'kernel.tasks',
          event: 'task.cancelled',
          message: `任务已取消：${task.title}`,
          pluginId: task.pluginId,
          detail: { taskId: task.id },
        });
        persist();
        return cancelled;
      }
      if (retryable && task.attempts < task.maxAttempts) {
        const backoff = Math.min(30, Math.max(1, 2 ** Math.max(0, task.attempts - 1)));
        const nextRetryAt = plusSeconds(backoff);
        const waiting = replaceTask({
          ...task,
          status: 'retry_wait',
          message: `第 ${task.attempts} 次尝试失败，${backoff} 秒后自动重试`,
          error: text,
          nextRetryAt,
          updatedAt: now,
        });
        appendLog({
          level: 'warn',
          source: 'kernel.tasks',
          event: 'task.retry_scheduled',
          message: `任务将在稍后重试：${task.title}`,
          pluginId: task.pluginId,
          detail: { taskId: task.id, attempts: task.attempts, maxAttempts: task.maxAttempts, error: text, nextRetryAt },
        });
        persist();
        return waiting;
      }
      const failed = replaceTask({
        ...task,
        status: 'failed',
        message: task.maxAttempts > 1 && task.attempts >= task.maxAttempts ? `执行失败（已尝试 ${task.attempts} 次）` : '执行失败',
        error: text,
        nextRetryAt: null,
        updatedAt: now,
        finishedAt: now,
      });
      appendLog({
        level: 'error',
        source: 'kernel.tasks',
        event: 'task.failed',
        message: `任务失败：${task.title}`,
        pluginId: task.pluginId,
        detail: { taskId: task.id, attempts: task.attempts, maxAttempts: task.maxAttempts, error: text },
      });
      persist();
      return failed;
    },
    async taskCancel(id) {
      const task = getTask(id);
      const now = nowIso();
      if (task.status === 'queued' || task.status === 'retry_wait') {
        const cancelled = replaceTask({
          ...task,
          status: 'cancelled',
          cancelRequested: true,
          message: '已取消',
          nextRetryAt: null,
          updatedAt: now,
          finishedAt: now,
        });
        appendLog({
          level: 'info',
          source: 'kernel.tasks',
          event: 'task.cancel_requested',
          message: `已请求取消任务：${task.title}`,
          pluginId: task.pluginId,
          detail: { taskId: task.id, status: 'cancelled' },
        });
        persist();
        return cancelled;
      }
      if (task.status === 'running') {
        const requested = replaceTask({ ...task, cancelRequested: true, message: '正在取消…', updatedAt: now });
        appendLog({
          level: 'info',
          source: 'kernel.tasks',
          event: 'task.cancel_requested',
          message: `已请求取消任务：${task.title}`,
          pluginId: task.pluginId,
          detail: { taskId: task.id, status: 'running' },
        });
        persist();
        return requested;
      }
      return clone(task);
    },
    async taskFinishCancel(id) {
      const task = getTask(id);
      if (['completed', 'failed', 'cancelled'].includes(task.status)) return clone(task);
      const now = nowIso();
      const cancelled = replaceTask({
        ...task,
        status: 'cancelled',
        cancelRequested: true,
        message: '已取消',
        nextRetryAt: null,
        updatedAt: now,
        finishedAt: now,
      });
      appendLog({
        level: 'info',
        source: 'kernel.tasks',
        event: 'task.cancelled',
        message: `任务已取消：${task.title}`,
        pluginId: task.pluginId,
        detail: { taskId: task.id },
      });
      persist();
      return cancelled;
    },
    async taskRetry(id) {
      const task = getTask(id);
      if (task.status !== 'failed' && task.status !== 'cancelled') {
        fail('conflict', `任务当前状态为 ${task.status}，无法重试`);
      }
      const retried = replaceTask({
        ...task,
        status: 'queued',
        progress: 0,
        message: '等待重试',
        error: null,
        attempts: 0,
        result: null,
        cancelRequested: false,
        nextRetryAt: null,
        finishedAt: null,
        updatedAt: nowIso(),
      });
      appendLog({
        level: 'info',
        source: 'kernel.tasks',
        event: 'task.retry_requested',
        message: `已重新排队任务：${task.title}`,
        pluginId: task.pluginId,
        detail: { taskId: task.id },
      });
      persist();
      return retried;
    },
    async taskRecoverStale(reason) {
      let count = 0;
      const now = nowIso();
      db.tasks = db.tasks.map((task) => {
        if (!['queued', 'running', 'retry_wait'].includes(task.status)) return task;
        count += 1;
        return {
          ...task,
          status: 'failed',
          error: reason ?? '应用上次退出时任务尚未完成，执行上下文已丢失',
          message: '会话中断',
          cancelRequested: false,
          nextRetryAt: null,
          updatedAt: now,
          finishedAt: now,
        };
      });
      persist();
      return count;
    },
    async taskList(limit = 200) {
      return clone(
        [...db.tasks]
          .sort((a, b) => b.createdAt.localeCompare(a.createdAt) || b.id.localeCompare(a.id))
          .slice(0, Math.max(1, Math.min(500, limit))),
      );
    },
    async taskClearFinished() {
      const before = db.tasks.length;
      db.tasks = db.tasks.filter((task) => !['completed', 'failed', 'cancelled'].includes(task.status));
      persist();
      return before - db.tasks.length;
    },

    async logAppend(request) {
      const entry = appendLog(request);
      persist();
      return clone(entry);
    },
    async logList(query?: LogListQuery) {
      let rows = [...db.logs];
      if (query?.level && query.level !== 'all') {
        rows = rows.filter((entry) => entry.level === query.level);
      }
      const search = query?.search?.trim().toLowerCase();
      if (search) {
        rows = rows.filter((entry) =>
          `${entry.source} ${entry.event} ${entry.message}`.toLowerCase().includes(search),
        );
      }
      const offset = query?.offset ?? 0;
      return clone(rows.slice(offset, offset + (query?.limit ?? 200)));
    },
    async logClear() {
      const removed = db.logs.length;
      db.logs = [];
      persist();
      return removed;
    },
    async onLog() {
      return () => undefined;
    },

    async updateCheck(currentVersion): Promise<UpdateCheckResult> {
      return {
        status: 'unconfigured',
        currentVersion: currentVersion ?? '0.1.0',
        latestVersion: null,
        url: null,
        source: null,
        message: '浏览器预览不连接更新服务；桌面端会读取 update-sources.json 中配置的 GitHub / GitCode 发布源。',
        checkedAt: nowIso(),
        feedsConfigured: 0,
        notes: null,
      };
    },
    async onInputCaptured() {
      return () => undefined;
    },
  };
}
