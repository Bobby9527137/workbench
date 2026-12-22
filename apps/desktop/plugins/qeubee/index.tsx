import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import {
  definePlugin,
  type JsonObject,
  type JsonValue,
  type NetworkSecretStatus,
  type PanelProps,
  type PluginContext,
} from '@workbench/sdk';
import {
  Badge,
  Button,
  Callout,
  Card,
  DataTable,
  EmptyState,
  Field,
  Icon,
  Input,
  PageHeader,
  type DataTableColumn,
} from '@workbench/ui';

/* ─────────────────────────── 类型与解析工具 ─────────────────────────── */

interface QbApi {
  apiName: string;
  apiDesc: string;
}

interface QbParamInfo {
  name: string;
  desc: string;
  type: string;
  required: boolean;
  defaultValue: string;
  sample: string;
  group: string;
}

interface QbFieldInfo {
  name: string;
  desc: string;
  sample: string;
}

interface QbApiDetail {
  apiName: string;
  apiDesc: string;
  params: QbParamInfo[];
  resultFields: QbFieldInfo[];
  raw: unknown;
}

interface QbTable {
  columns: Array<{ key: string; header: string }>;
  rows: Array<Record<string, string>>;
  total: number;
}

interface QbResult {
  ok: boolean;
  apiName: string;
  title: string;
  facts: Array<{ label: string; value: string }>;
  table?: QbTable;
  text?: string;
  raw?: unknown;
  error?: string;
  elapsedMs: number;
}

interface QbHistoryItem {
  id: string;
  apiName: string;
  title: string;
  ok: boolean;
  rowCount: number;
  durationMs: number;
  createdAt: string;
}

interface QbToolNames {
  listApis: string;
  getDetail: string;
  queryData: string;
}

type FieldValues = Record<string, string>;

function errorText(error: unknown): string {
  if (error && typeof error === 'object' && 'message' in error) {
    const message = (error as { message?: unknown }).message;
    if (typeof message === 'string' && message.trim()) return message;
  }
  return String(error);
}

function asRecord(value: unknown): Record<string, unknown> | null {
  if (value && typeof value === 'object' && !Array.isArray(value)) return value as Record<string, unknown>;
  return null;
}

function asArray(value: unknown): unknown[] {
  return Array.isArray(value) ? value : [];
}

function textValue(value: unknown, fallback = ''): string {
  if (typeof value === 'string') return value;
  if (typeof value === 'number' || typeof value === 'boolean') return String(value);
  return fallback;
}

function parseJsonText(text: string): unknown {
  const clean = text.trim();
  if (!clean) return text;
  try {
    return JSON.parse(clean) as unknown;
  } catch {
    return text;
  }
}

function mcpText(record: Record<string, unknown>): string {
  const parts: string[] = [];
  for (const item of asArray(record.content)) {
    const block = asRecord(item);
    if (!block) continue;
    if (block.type === 'text' && typeof block.text === 'string') parts.push(block.text);
  }
  return parts.join('\n').trim();
}

/** 从 MCP tools/call 结果中提取业务数据；兼容 structuredContent 与文本 JSON。 */
function extractMcpPayload(resultBody: JsonValue, toolLabel: string): unknown {
  const record = asRecord(resultBody);
  if (!record) {
    if (typeof resultBody === 'string') return parseJsonText(resultBody);
    return resultBody;
  }
  if (record.isError === true) {
    const message = mcpText(record) || textValue(record.message, `${toolLabel} 返回错误`);
    throw new Error(message);
  }
  if (record.structuredContent !== undefined && record.structuredContent !== null) {
    return record.structuredContent;
  }
  const text = mcpText(record);
  if (text) {
    const parsed = parseJsonText(text);
    if (typeof parsed === 'string') return parsed;
    return parsed;
  }
  return record;
}

function normalizeApiItem(value: unknown): QbApi | null {
  const record = asRecord(value);
  if (!record) return null;
  const apiName = textValue(record.apiName ?? record.api_name ?? record.name ?? record.api).trim();
  if (!apiName) return null;
  const apiDesc = textValue(record.apiDesc ?? record.api_desc ?? record.desc ?? record.description).trim();
  return { apiName, apiDesc };
}

function normalizeApiList(payload: unknown): QbApi[] {
  const result: QbApi[] = [];
  const seen = new Set<string>();
  const queue: Array<{ value: unknown; depth: number }> = [{ value: payload, depth: 0 }];
  const arrays: unknown[][] = [];
  while (queue.length > 0) {
    const current = queue.shift();
    if (!current || current.depth > 4) continue;
    if (Array.isArray(current.value)) {
      arrays.push(current.value);
      continue;
    }
    const record = asRecord(current.value);
    if (!record) continue;
    for (const value of Object.values(record)) {
      queue.push({ value, depth: current.depth + 1 });
    }
  }
  for (const array of arrays) {
    for (const item of array) {
      const api = normalizeApiItem(item);
      if (api && !seen.has(api.apiName)) {
        seen.add(api.apiName);
        result.push(api);
      }
    }
    if (result.length > 0) break;
  }
  return result;
}

function findDetailCandidate(payload: unknown): Record<string, unknown> | null {
  const queue: Array<{ value: unknown; depth: number }> = [{ value: payload, depth: 0 }];
  while (queue.length > 0) {
    const current = queue.shift();
    if (!current || current.depth > 4) continue;
    const record = asRecord(current.value);
    if (!record) continue;
    if ('params' in record || 'resultFields' in record || 'parameters' in record) return record;
    for (const value of Object.values(record)) {
      queue.push({ value, depth: current.depth + 1 });
    }
  }
  return asRecord(payload);
}

function normalizeDetail(payload: unknown, apiName: string): QbApiDetail | null {
  const candidate = findDetailCandidate(payload);
  if (!candidate) return null;
  const rawParams = asArray(candidate.params ?? candidate.parameters ?? candidate.inputParams);
  const rawFields = asArray(candidate.resultFields ?? candidate.fields ?? candidate.outputFields);
  if (rawParams.length === 0 && rawFields.length === 0) {
    // 允许无参数 API，但必须有明确的结构化响应对象
    const keys = Object.keys(candidate);
    if (keys.length === 0) return null;
  }
  const params: QbParamInfo[] = [];
  for (const item of rawParams) {
    const record = asRecord(item);
    if (!record) continue;
    const name = textValue(record.paramName ?? record.name).trim();
    if (!name) continue;
    const nullAble = record.isNullAble ?? record.isNullable ?? record.nullable;
    const required = record.required === true || nullAble === false;
    params.push({
      name,
      desc: textValue(record.paramDesc ?? record.description ?? record.desc).trim(),
      type: textValue(record.paramType ?? record.type).trim(),
      required,
      defaultValue: textValue(record.defaultValue ?? record.default),
      sample: textValue(record.paramSample ?? record.sampleValue ?? record.sample),
      group: textValue(record.paramGroup ?? record.group).trim(),
    });
  }
  const resultFields: QbFieldInfo[] = [];
  for (const item of rawFields) {
    const record = asRecord(item);
    if (!record) continue;
    const name = textValue(record.fieldName ?? record.name).trim();
    if (!name) continue;
    resultFields.push({
      name,
      desc: textValue(record.fieldDesc ?? record.description ?? record.desc).trim(),
      sample: textValue(record.sampleValue ?? record.sample).trim(),
    });
  }
  return {
    apiName,
    apiDesc: textValue(candidate.apiDesc ?? candidate.description).trim(),
    params,
    resultFields,
    raw: payload,
  };
}

function initialValues(detail: QbApiDetail): FieldValues {
  const values: FieldValues = {};
  for (const param of detail.params) {
    values[param.name] = param.defaultValue || param.sample;
  }
  return values;
}

function coerceValue(raw: string, type: string): JsonValue {
  const normalized = type.toLowerCase();
  if (/(bool|boolean)/.test(normalized)) {
    if (raw === 'true') return true;
    if (raw === 'false') return false;
    return raw;
  }
  if (/(array|list|json|object)/.test(normalized)) {
    try {
      return JSON.parse(raw) as JsonValue;
    } catch {
      return raw;
    }
  }
  if (/(int|integer|number|float|double|decimal|long|short)/.test(normalized)) {
    const number = Number(raw);
    if (raw.trim() !== '' && Number.isFinite(number)) return number;
  }
  return raw;
}

function buildParams(detail: QbApiDetail, values: FieldValues): { params: JsonObject; missing: string[] } {
  const params: JsonObject = {};
  const missing: string[] = [];
  for (const param of detail.params) {
    const raw = (values[param.name] ?? '').trim();
    if (!raw) {
      if (param.required) missing.push(param.name);
      continue;
    }
    params[param.name] = coerceValue(raw, param.type);
  }
  return { params, missing };
}

function findRows(payload: unknown): Array<Record<string, unknown>> | null {
  const queue: Array<{ value: unknown; depth: number }> = [{ value: payload, depth: 0 }];
  let emptyArraySeen = false;
  while (queue.length > 0) {
    const current = queue.shift();
    if (!current || current.depth > 5) continue;
    if (Array.isArray(current.value)) {
      if (current.value.length === 0) {
        emptyArraySeen = true;
        continue;
      }
      const objects = current.value.filter((item) => asRecord(item) !== null);
      if (objects.length > 0) {
        return current.value.map((item) => {
          const record = asRecord(item);
          return record ?? { value: item };
        });
      }
      if (current.value.every((item) => typeof item !== 'object' || item === null)) {
        return current.value.map((item) => ({ value: item }));
      }
      continue;
    }
    const record = asRecord(current.value);
    if (!record) continue;
    for (const value of Object.values(record)) {
      queue.push({ value, depth: current.depth + 1 });
    }
  }
  return emptyArraySeen ? [] : null;
}

function displayValue(value: unknown): string {
  if (value === null || value === undefined) return '—';
  if (typeof value === 'string') return value;
  if (typeof value === 'number' || typeof value === 'boolean') return String(value);
  try {
    return JSON.stringify(value);
  } catch {
    return String(value);
  }
}

function buildTable(rows: Array<Record<string, unknown>>, fields: QbFieldInfo[]): QbTable {
  const fieldNames = new Set<string>();
  for (const row of rows.slice(0, 60)) {
    for (const key of Object.keys(row)) fieldNames.add(key);
  }
  if (fieldNames.size === 0) fieldNames.add('value');
  const keys = Array.from(fieldNames).slice(0, 20);
  const descriptions = new Map(fields.map((field) => [field.name, field.desc]));
  const columns = keys.map((key) => ({ key, header: descriptions.get(key) || key }));
  const limited = rows.slice(0, 200).map((row) => {
    const mapped: Record<string, string> = {};
    for (const key of keys) mapped[key] = displayValue(row[key]);
    return mapped;
  });
  return { columns, rows: limited, total: rows.length };
}

function formatRaw(value: unknown): string {
  if (typeof value === 'string') return value.length > 12000 ? `${value.slice(0, 12000)}\n…` : value;
  try {
    const text = JSON.stringify(value, null, 2);
    return text.length > 12000 ? `${text.slice(0, 12000)}\n…` : text;
  } catch {
    return String(value);
  }
}

function formatTime(iso: string): string {
  const date = new Date(iso);
  if (Number.isNaN(date.getTime())) return iso.slice(0, 16).replace('T', ' ');
  return date.toLocaleTimeString('zh-CN', { hour: '2-digit', minute: '2-digit' });
}

async function loadHistory(ctx: PluginContext): Promise<QbHistoryItem[]> {
  try {
    const records = await ctx.storage.list('runs', { limit: 30 });
    const mapped: QbHistoryItem[] = [];
    for (const record of records) {
      const data = asRecord(record.data);
      if (!data || typeof data.apiName !== 'string' || typeof data.title !== 'string') continue;
      mapped.push({
        id: record.id,
        apiName: data.apiName,
        title: data.title,
        ok: data.ok === true,
        rowCount: typeof data.rowCount === 'number' ? data.rowCount : 0,
        durationMs: typeof data.durationMs === 'number' ? data.durationMs : 0,
        createdAt: typeof data.createdAt === 'string' ? data.createdAt : '',
      });
    }
    return mapped;
  } catch (error) {
    ctx.logger.warn('qb.history.load', `读取 QB 查询记录失败：${errorText(error)}`);
    return [];
  }
}

/* ─────────────────────────── 结果与历史组件 ─────────────────────────── */

function ResultPanel({ result, running }: { result: QbResult | null; running: boolean }) {
  if (running) {
    return (
      <div className="qb-result-empty">
        <EmptyState icon={<Icon name="refresh" size={24} />} title="正在查询 QB MCP" description="等待 qeubee 返回数据，单次查询最长约 75 秒。" />
      </div>
    );
  }
  if (!result) {
    return (
      <div className="qb-result-empty">
        <EmptyState
          icon={<Icon name="layers" size={24} />}
          title="选择一个已授权 API 开始"
          description="先在左侧保存 Access Key 并读取清单，再选择 API、填写参数后运行；也可点右上角「随机实例」直接体验。"
        />
      </div>
    );
  }
  const columns: Array<DataTableColumn<Record<string, string>>> = result.table
    ? result.table.columns.map((column) => ({
        key: column.key,
        header: column.header,
        render: (row) => row[column.key] ?? '—',
      }))
    : [];
  return (
    <div className="qb-result" data-testid="qb-result">
      <div className="qb-result-head">
        <div>
          <span className="qb-eyebrow">QUERY RESULT · MCP</span>
          <h3>{result.title}</h3>
          <code>{result.apiName}</code>
        </div>
        <Badge tone={result.ok ? 'success' : 'danger'}>{result.ok ? '查询成功' : '查询失败'}</Badge>
      </div>
      <div className="qb-facts">
        {result.facts.map((fact) => (
          <div className="qb-fact" key={`${fact.label}-${fact.value}`}>
            <span>{fact.label}</span>
            <strong>{fact.value}</strong>
          </div>
        ))}
      </div>
      {result.error ? (
        <Callout tone="danger" title="查询失败">
          {result.error}
        </Callout>
      ) : null}
      {result.table ? (
        <DataTable<Record<string, string>>
          columns={columns}
          rows={result.table.rows}
          getRowKey={(_, index) => String(index)}
          ariaLabel="QB 查询结果"
          className="qb-table"
          empty="接口返回成功，但没有可表格化的数据行"
          footer={
            result.table.total > result.table.rows.length ? (
              <span>共 {result.table.total} 行，当前展示前 {result.table.rows.length} 行。</span>
            ) : undefined
          }
        />
      ) : null}
      {!result.table && result.ok ? (
        <p className="qb-hint">返回内容不是表格结构，可直接展开下方原始 JSON 查看。</p>
      ) : null}
      {result.text ? <pre className="qb-pre">{result.text}</pre> : null}
      {result.raw !== undefined ? (
        <details className="qb-raw">
          <summary>原始返回 JSON</summary>
          <pre>{formatRaw(result.raw)}</pre>
        </details>
      ) : null}
    </div>
  );
}

function HistoryCard({ items }: { items: QbHistoryItem[] }) {
  return (
    <Card className="qb-card qb-history-card">
      <div className="qb-section-head">
        <div>
          <span className="qb-eyebrow">LOCAL HISTORY · JSON</span>
          <h3>最近 QB 查询</h3>
        </div>
        <Badge tone="neutral">{items.length} 条</Badge>
      </div>
      {items.length === 0 ? (
        <p className="qb-hint">还没有本地查询记录；成功查询一次后，这里会保存 API、行数和耗时摘要。</p>
      ) : (
        <ul className="qb-history-list">
          {items.slice(0, 6).map((item) => (
            <li key={item.id} className="qb-history-item" data-testid="qb-history-item">
              <span className={`qb-history-dot ${item.ok ? 'is-ok' : 'is-failed'}`} aria-hidden="true" />
              <div className="qb-history-main">
                <strong>{item.title}</strong>
                <code>{item.apiName}</code>
              </div>
              <div className="qb-history-meta">
                <span>{item.rowCount} 行</span>
                <span>{item.durationMs} ms</span>
                <span>{item.createdAt ? formatTime(item.createdAt) : '—'}</span>
              </div>
            </li>
          ))}
        </ul>
      )}
    </Card>
  );
}

/* ─────────────────────────── 主工作区 ─────────────────────────── */

function QeubeeWorkspace({ ctx }: PanelProps) {
  const [secrets, setSecrets] = useState<NetworkSecretStatus[]>([]);
  const [accessKeyInput, setAccessKeyInput] = useState('');
  const [tokenInput, setTokenInput] = useState('');
  const [credentialError, setCredentialError] = useState('');
  const [secretsBusy, setSecretsBusy] = useState(false);
  const [connStatus, setConnStatus] = useState<'idle' | 'connecting' | 'ready' | 'error'>('idle');
  const [connError, setConnError] = useState('');
  const [apis, setApis] = useState<QbApi[]>([]);
  const [apiFilter, setApiFilter] = useState('');
  const [selectedName, setSelectedName] = useState<string | null>(null);
  const [detail, setDetail] = useState<QbApiDetail | null>(null);
  const [detailLoading, setDetailLoading] = useState(false);
  const [detailError, setDetailError] = useState('');
  const [values, setValues] = useState<FieldValues>({});
  const [paramErrors, setParamErrors] = useState<Record<string, string>>({});
  const [result, setResult] = useState<QbResult | null>(null);
  const [running, setRunning] = useState(false);
  const [history, setHistory] = useState<QbHistoryItem[]>([]);

  const detailCache = useRef(new Map<string, QbApiDetail>());
  const detailRequestSeq = useRef(0);
  const toolNamesRef = useRef<QbToolNames | null>(null);

  const qbSecret = secrets.find((item) => item.provider === 'qeubee');
  const configured = Boolean(qbSecret?.configured);
  const hasAccessKey = Boolean(qbSecret?.fields.accessKey);
  const hasAccessToken = Boolean(qbSecret?.fields.accessToken);

  const refreshHistory = useCallback(async () => {
    const items = await loadHistory(ctx);
    setHistory(items);
  }, [ctx]);

  const connectAndList = useCallback(async () => {
    setConnStatus('connecting');
    setConnError('');
    toolNamesRef.current = null;
    try {
      await ctx.network.request({ provider: 'qeubee', endpoint: 'connect' });
      const toolsResponse = await ctx.network.request({ provider: 'qeubee', endpoint: 'list_tools' });
      const toolsRecord = asRecord(toolsResponse.body);
      const toolNames: string[] = [];
      for (const item of asArray(toolsRecord?.tools)) {
        const record = asRecord(item);
        if (record && typeof record.name === 'string') toolNames.push(record.name);
      }
      const pick = (suffix: string) =>
        toolNames.find(
          (name) => name === suffix || name.endsWith(`.${suffix}`) || name.endsWith(`_${suffix}`) || name.endsWith(`__${suffix}`),
        ) ?? '';
      const resolved: QbToolNames = {
        listApis: pick('listAvailableApis'),
        getDetail: pick('getApiDetail'),
        queryData: pick('queryData'),
      };
      if (!resolved.listApis || !resolved.getDetail || !resolved.queryData) {
        throw new Error('qeubee MCP 未返回预期的 sumscope-data 工具（listAvailableApis / getApiDetail / queryData）。请确认账号已开通对应 MCP 权限。');
      }
      toolNamesRef.current = resolved;
      const listResponse = await ctx.network.request({
        provider: 'qeubee',
        endpoint: 'call_tool',
        payload: { name: resolved.listApis, arguments: {} },
      });
      const listPayload = extractMcpPayload(listResponse.body, 'listAvailableApis');
      const normalized = normalizeApiList(listPayload);
      setApis(normalized);
      setSelectedName((current) => {
        if (current && normalized.some((api) => api.apiName === current)) return current;
        setDetail(null);
        setDetailError('');
        setResult(null);
        return null;
      });
      setConnStatus('ready');
    } catch (error) {
      setConnStatus('error');
      setConnError(errorText(error));
    }
  }, [ctx]);

  useEffect(() => {
    let cancelled = false;
    void (async () => {
      try {
        const statuses = await ctx.network.secretStatus();
        if (cancelled) return;
        setSecrets(statuses);
        const secret = statuses.find((item) => item.provider === 'qeubee');
        if (secret?.configured) await connectAndList();
      } catch (error) {
        if (!cancelled) {
          setConnStatus('error');
          setConnError(`读取凭据状态失败：${errorText(error)}`);
        }
      }
    })();
    void refreshHistory();
    return () => {
      cancelled = true;
    };
  }, [ctx, connectAndList, refreshHistory]);

  const saveSecret = async (field: 'accessKey' | 'accessToken', rawValue: string, clearInput: () => void) => {
    if (secretsBusy) return;
    const clean = rawValue.trim();
    if (clean.length < 8) {
      setCredentialError('凭据至少需要 8 个字符；请粘贴完整的 qeubee MCP Access Key 或 OAuth Token。');
      return;
    }
    setSecretsBusy(true);
    setCredentialError('');
    try {
      const statuses = await ctx.network.setSecret('qeubee', field, clean);
      setSecrets(statuses);
      clearInput();
      await connectAndList();
    } catch (error) {
      setCredentialError(errorText(error));
    } finally {
      setSecretsBusy(false);
    }
  };

  const clearSecrets = async () => {
    if (secretsBusy) return;
    setSecretsBusy(true);
    setCredentialError('');
    setConnError('');
    try {
      const statuses = await ctx.network.clearSecret('qeubee');
      setSecrets(statuses);
      setApis([]);
      setSelectedName(null);
      setDetail(null);
      setDetailError('');
      setDetailLoading(false);
      setResult(null);
      setParamErrors({});
      setValues({});
      setConnStatus('idle');
      toolNamesRef.current = null;
      detailCache.current.clear();
    } catch (error) {
      setCredentialError(errorText(error));
    } finally {
      setSecretsBusy(false);
    }
  };

  const ensureDetail = useCallback(async (api: QbApi, updateUi: boolean): Promise<QbApiDetail> => {
    const cached = detailCache.current.get(api.apiName);
    if (cached) {
      if (updateUi) {
        setDetail(cached);
        setValues(initialValues(cached));
        setDetailError('');
        setDetailLoading(false);
      }
      return cached;
    }
    const names = toolNamesRef.current;
    if (!names) throw new Error('尚未连接 qeubee MCP，请先保存凭据并读取授权清单。');
    const seq = ++detailRequestSeq.current;
    if (updateUi) {
      setDetailLoading(true);
      setDetailError('');
      setDetail(null);
      setValues({});
      setParamErrors({});
    }
    try {
      const response = await ctx.network.request({
        provider: 'qeubee',
        endpoint: 'call_tool',
        payload: { name: names.getDetail, arguments: { apiName: api.apiName } },
      });
      const payload = extractMcpPayload(response.body, 'getApiDetail');
      const parsed = normalizeDetail(payload, api.apiName);
      if (!parsed) throw new Error(`无法解析 ${api.apiName} 的参数定义，请检查 MCP 返回结构。`);
      detailCache.current.set(api.apiName, parsed);
      if (updateUi && seq === detailRequestSeq.current) {
        setDetail(parsed);
        setValues(initialValues(parsed));
      }
      return parsed;
    } catch (error) {
      if (updateUi && seq === detailRequestSeq.current) setDetailError(errorText(error));
      throw error;
    } finally {
      if (updateUi && seq === detailRequestSeq.current) setDetailLoading(false);
    }
  }, [ctx]);

  const selectApi = async (api: QbApi) => {
    setSelectedName(api.apiName);
    setResult(null);
    setParamErrors({});
    setDetailError('');
    setDetail(null);
    setValues({});
    try {
      await ensureDetail(api, true);
    } catch {
      // 错误已由 ensureDetail 写入 detailError
    }
  };

  const runQuery = useCallback(async (api: QbApi, apiDetail: QbApiDetail, input: FieldValues) => {
    const names = toolNamesRef.current;
    if (!names) throw new Error('尚未连接 qeubee MCP，请先读取授权清单。');
    const { params, missing } = buildParams(apiDetail, input);
    if (missing.length > 0) {
      setParamErrors(Object.fromEntries(missing.map((name) => [name, '必填参数不能为空'])));
      return;
    }
    setParamErrors({});
    setRunning(true);
    const startedAt = performance.now();
    const title = api.apiDesc || api.apiName;
    try {
      const response = await ctx.network.request({
        provider: 'qeubee',
        endpoint: 'call_tool',
        payload: { name: names.queryData, arguments: { apiName: api.apiName, params } },
      });
      const payload = extractMcpPayload(response.body, 'queryData');
      const elapsedMs = performance.now() - startedAt;
      const rows = findRows(payload);
      const table = rows && rows.length > 0 ? buildTable(rows, apiDetail.resultFields) : undefined;
      const rowCount = rows ? rows.length : 0;
      const scalarFacts: Array<{ label: string; value: string }> = [];
      const payloadRecord = asRecord(payload);
      if (payloadRecord) {
        for (const [key, value] of Object.entries(payloadRecord)) {
          if (scalarFacts.length >= 3) break;
          if (typeof value === 'string' || typeof value === 'number' || typeof value === 'boolean') {
            scalarFacts.push({ label: key, value: displayValue(value) });
          }
        }
      }
      const next: QbResult = {
        ok: true,
        apiName: api.apiName,
        title,
        facts: [
          { label: 'API', value: api.apiName },
          { label: '结果行数', value: String(rowCount) },
          { label: '耗时', value: `${Math.round(elapsedMs)} ms` },
          ...scalarFacts,
        ],
        table,
        text: typeof payload === 'string' ? payload : undefined,
        raw: payload,
        elapsedMs,
      };
      setResult(next);
      const historyRecord = {
        apiName: api.apiName,
        title,
        ok: true,
        rowCount,
        durationMs: Math.round(elapsedMs),
        createdAt: new Date().toISOString(),
      };
      try {
        await ctx.storage.put('runs', null, historyRecord);
        await refreshHistory();
      } catch (error) {
        ctx.logger.warn('qb.history.save', `保存 QB 查询记录失败：${errorText(error)}`);
      }
    } catch (error) {
      const elapsedMs = performance.now() - startedAt;
      setResult({
        ok: false,
        apiName: api.apiName,
        title,
        facts: [
          { label: 'API', value: api.apiName },
          { label: '耗时', value: `${Math.round(elapsedMs)} ms` },
        ],
        error: errorText(error),
        elapsedMs,
      });
    } finally {
      setRunning(false);
    }
  }, [ctx, refreshHistory]);

  const runExample = useCallback(async (api: QbApi) => {
    setSelectedName(api.apiName);
    setResult(null);
    setParamErrors({});
    setDetailError('');
    try {
      const apiDetail = await ensureDetail(api, true);
      const sampleValues = initialValues(apiDetail);
      setValues(sampleValues);
      await runQuery(api, apiDetail, sampleValues);
    } catch {
      // ensureDetail 已经展示错误
    }
  }, [ensureDetail, runQuery]);

  useEffect(() => {
    if (connStatus === 'ready' && apis.length > 0) {
      const examples = apis.slice(0, 12).map((api) => ({
        id: `qb-api-${api.apiName}`,
        title: api.apiDesc || api.apiName,
        hint: `QB MCP · ${api.apiName}`,
        apply: async () => {
          await runExample(api);
        },
      }));
      return ctx.examples.register('console', examples);
    }
    return ctx.examples.register('console', [
      {
        id: 'qb-refresh-catalog',
        title: '连接并读取 QB 授权 API 清单',
        hint: '建立 qeubee MCP 会话，刷新当前账号已授权的数据接口',
        apply: async () => {
          await connectAndList();
        },
      },
    ]);
  }, [apis, connStatus, connectAndList, ctx.examples, runExample]);

  const visibleApis = useMemo(() => {
    const query = apiFilter.trim().toLowerCase();
    if (!query) return apis;
    return apis.filter((api) => `${api.apiName} ${api.apiDesc}`.toLowerCase().includes(query));
  }, [apiFilter, apis]);

  const selectedApi = selectedName ? apis.find((api) => api.apiName === selectedName) ?? null : null;

  const resetValues = () => {
    if (!detail) return;
    setValues(initialValues(detail));
    setParamErrors({});
  };

  const statusTone = connStatus === 'ready' ? 'success' : connStatus === 'error' ? 'danger' : 'neutral';
  const statusLabel =
    connStatus === 'ready'
      ? `已连接 · ${apis.length} 个 API`
      : connStatus === 'connecting'
        ? '连接中…'
        : connStatus === 'error'
          ? '连接失败'
          : configured
            ? '凭据已保存'
            : '未配置';

  return (
    <div className="page qb-page" data-testid="qb-page">
      <PageHeader
        eyebrow="QB 数据 · 森浦 qeubee MCP"
        title="QB 数据"
        meta={
          <span className="qb-meta">
            <Badge tone={statusTone}>{statusLabel}</Badge>
            <Badge tone="neutral">官方 MCP</Badge>
          </span>
        }
        help={
          <>
            <strong>通过森浦 qeubee 官方 MCP 端点读取账号已授权的数据。</strong>
            <br />
            保存 Access Key 后，插件会先调用 <code>listAvailableApis</code> 获取当前账号的授权清单，再按需调用{' '}
            <code>getApiDetail</code> 生成参数表单，最后用 <code>queryData</code> 查询。清单为空时说明当前账号尚未开通对应 MCP 数据接口，请联系森浦客服或客户经理。
            <br />
            凭据只由内核保存并注入请求头，不会回显到页面；Access Key 与可选 OAuth Token 可同时配置。
          </>
        }
        helpLabel="关于 QB 数据"
      />

      <div className="qb-layout">
        <aside className="qb-side">
          <Card className="qb-card">
            <div className="qb-section-head">
              <div>
                <span className="qb-eyebrow">CONNECTION · QEUBEE MCP</span>
                <h3>QB 访问凭据</h3>
              </div>
              <Badge tone={configured ? 'success' : 'neutral'}>{configured ? '已配置' : '未配置'}</Badge>
            </div>
            <p className="qb-hint">
              使用森浦 qeubee 的 API/MCP 权限：粘贴 Access Key（X-Access-Key），或仅粘贴 OAuth Access Token。凭据保存在本机密钥目录，不会回显。
            </p>
            <Field
              label="Access Key"
              htmlFor="qb-access-key"
              help="qeubee MCP 的 X-Access-Key。可在已开通 MCP 权限的账号/连接器中获取；保存后会立即尝试建立会话并读取授权 API 清单。"
            >
              <Input
                id="qb-access-key"
                type="password"
                autoComplete="off"
                placeholder={hasAccessKey ? '已保存，输入新 Key 可替换' : '输入 X-Access-Key'}
                value={accessKeyInput}
                onChange={(event) => setAccessKeyInput(event.target.value)}
                data-testid="qb-access-key"
              />
            </Field>
            <div className="qb-card-actions">
              <Button
                variant="primary"
                size="sm"
                type="button"
                loading={secretsBusy}
                onClick={() => void saveSecret('accessKey', accessKeyInput, () => setAccessKeyInput(''))}
                data-testid="qb-save-key"
              >
                保存并连接
              </Button>
              <Button
                variant="ghost"
                size="sm"
                type="button"
                disabled={!configured || secretsBusy}
                onClick={() => void clearSecrets()}
                data-testid="qb-clear-secrets"
              >
                清除凭据
              </Button>
            </div>
            <div className="qb-token-flags" aria-label="QB 凭据字段状态">
              <span className={hasAccessKey ? 'is-ready' : ''}>Access Key {hasAccessKey ? '已保存' : '未保存'}</span>
              <span className={hasAccessToken ? 'is-ready' : ''}>OAuth Token {hasAccessToken ? '已保存' : '未保存'}</span>
            </div>
            {credentialError ? <p className="qb-form-error" role="alert">{credentialError}</p> : null}
            <details className="qb-details">
              <summary>高级：OAuth Access Token（可选）</summary>
              <p className="qb-hint">
                如果账号通过 OAuth 获取了 Bearer Token，可在这里保存；它会作为 Authorization: Bearer 与 Access Key 一起发送，不替代 X-Access-Key 的账号配额规则。
              </p>
              <Field label="OAuth Access Token" htmlFor="qb-oauth-token" optional>
                <Input
                  id="qb-oauth-token"
                  type="password"
                  autoComplete="off"
                  placeholder={hasAccessToken ? '已保存，输入新 Token 可替换' : '粘贴 OAuth Access Token'}
                  value={tokenInput}
                  onChange={(event) => setTokenInput(event.target.value)}
                  data-testid="qb-oauth-token"
                />
              </Field>
              <div className="qb-card-actions">
                <Button
                  variant="secondary"
                  size="sm"
                  type="button"
                  disabled={secretsBusy}
                  onClick={() => void saveSecret('accessToken', tokenInput, () => setTokenInput(''))}
                  data-testid="qb-save-token"
                >
                  保存 Token
                </Button>
              </div>
            </details>
          </Card>

          <Card className="qb-card qb-api-card">
            <div className="qb-section-head">
              <div>
                <span className="qb-eyebrow">AUTHORIZED APIS · CATALOG</span>
                <h3>已授权 API</h3>
              </div>
              <div className="qb-api-head-actions">
                <Badge tone="neutral">{apis.length}</Badge>
                <Button
                  variant="ghost"
                  size="sm"
                  type="button"
                  leadingIcon={<Icon name="refresh" size={14} />}
                  loading={connStatus === 'connecting'}
                  disabled={!configured || secretsBusy}
                  onClick={() => void connectAndList()}
                  data-testid="qb-refresh-apis"
                >
                  刷新
                </Button>
              </div>
            </div>
            {connStatus === 'error' ? (
              <Callout tone="danger" title="连接失败">
                {connError}
              </Callout>
            ) : null}
            {connStatus === 'idle' ? <p className="qb-hint">保存 Access Key 后自动读取当前账号的授权清单。</p> : null}
            {connStatus === 'connecting' ? <p className="qb-hint">正在建立 qeubee MCP 会话并读取清单…</p> : null}
            {connStatus === 'ready' && apis.length === 0 ? (
              <EmptyState
                icon={<Icon name="layers" size={22} />}
                title="清单为空"
                description="当前账号暂未返回已授权 API。请联系森浦客服或客户经理开通 qeubee MCP 数据接口权限后再刷新。"
              />
            ) : null}
            {apis.length > 0 ? (
              <>
                <Input
                  type="search"
                  leading={<Icon name="search" size={14} />}
                  placeholder="筛选 API 名称或说明"
                  aria-label="筛选已授权 API"
                  value={apiFilter}
                  onChange={(event) => setApiFilter(event.target.value)}
                  data-testid="qb-api-filter"
                />
                <div className="qb-api-list" role="list">
                  {visibleApis.map((api) => (
                    <button
                      key={api.apiName}
                      type="button"
                      role="listitem"
                      className={`qb-api-item ${selectedName === api.apiName ? 'is-active' : ''}`}
                      onClick={() => void selectApi(api)}
                      data-testid="qb-api-item"
                      data-api-name={api.apiName}
                    >
                      <span className="qb-api-name">{api.apiName}</span>
                      <span className="qb-api-desc">{api.apiDesc || '（无说明）'}</span>
                    </button>
                  ))}
                </div>
                {visibleApis.length === 0 ? <p className="qb-hint">没有匹配的 API。</p> : null}
              </>
            ) : null}
          </Card>
        </aside>

        <section className="qb-main">
          <Card className="qb-card qb-console-card">
            <div className="qb-section-head qb-console-head">
              <div>
                <span className="qb-eyebrow">MCP WORKSPACE · DYNAMIC SCHEMA</span>
                <h3>{selectedApi ? selectedApi.apiDesc || selectedApi.apiName : '选择一个已授权 API'}</h3>
                {selectedApi ? <code className="qb-api-code">{selectedApi.apiName}</code> : null}
              </div>
              {selectedApi ? <Badge tone="success">已授权</Badge> : null}
            </div>

            {!selectedApi ? (
              <EmptyState
                icon={<Icon name="layers" size={24} />}
                title="从左侧清单选择一个 API"
                description="插件会读取该 API 的入参和出参定义，自动生成参数表单。也可以在右上角点「随机实例」，从当前已授权 API 中随机运行一个。"
              />
            ) : null}

            {selectedApi && detailLoading ? (
              <div className="qb-result-empty">
                <EmptyState icon={<Icon name="refresh" size={22} />} title="正在读取参数定义…" description={`getApiDetail(${selectedApi.apiName})`} />
              </div>
            ) : null}

            {selectedApi && detailError ? (
              <>
                <Callout tone="danger" title="读取参数定义失败">
                  {detailError}
                </Callout>
                <div className="qb-card-actions">
                  <Button
                    variant="secondary"
                    size="sm"
                    type="button"
                    onClick={() => void ensureDetail(selectedApi, true).catch(() => undefined)}
                  >
                    重试获取详情
                  </Button>
                </div>
              </>
            ) : null}

            {selectedApi && detail && !detailLoading && !detailError ? (
              <>
                <form
                  className="qb-form"
                  onSubmit={(event) => {
                    event.preventDefault();
                    void runQuery(selectedApi, detail, values);
                  }}
                >
                  {detail.apiDesc ? <p className="qb-hint qb-api-summary">{detail.apiDesc}</p> : null}
                  {detail.params.length === 0 ? (
                    <p className="qb-hint">该 API 无需入参，直接点击「查询数据」即可。</p>
                  ) : (
                    <div className="qb-fields">
                      {detail.params.map((param) => {
                        const value = values[param.name] ?? '';
                        const error = paramErrors[param.name];
                        return (
                          <Field
                            key={param.name}
                            className="qb-param"
                            label={
                              <>
                                {param.name}
                                {param.required ? <span className="qb-req"> *</span> : null}
                              </>
                            }
                            optional={!param.required}
                            htmlFor={`qb-param-${param.name}`}
                            help={
                              <span className="qb-param-help">
                                <strong>{param.name}</strong>：{param.desc || '无说明'}
                                <br />
                                类型：{param.type || '未标注'}；必填：{param.required ? '是' : '否'}
                                <br />
                                示例：{param.sample || '—'}；默认值：{param.defaultValue || '—'}
                                {param.group ? (
                                  <>
                                    <br />
                                    分组：{param.group}
                                  </>
                                ) : null}
                              </span>
                            }
                            error={error}
                            hint={param.group ? `分组：${param.group}` : undefined}
                          >
                            <Input
                              id={`qb-param-${param.name}`}
                              value={value}
                              placeholder={param.sample || param.defaultValue || param.type || '输入参数值'}
                              onChange={(event) => {
                                const next = event.target.value;
                                setValues((previous) => ({ ...previous, [param.name]: next }));
                                if (error) {
                                  setParamErrors((previous) => {
                                    const copy = { ...previous };
                                    delete copy[param.name];
                                    return copy;
                                  });
                                }
                              }}
                              invalid={Boolean(error)}
                              data-testid={`qb-param-${param.name}`}
                            />
                          </Field>
                        );
                      })}
                    </div>
                  )}

                  {detail.resultFields.length > 0 ? (
                    <details className="qb-details qb-fielddefs">
                      <summary>查看返回字段定义（{detail.resultFields.length}）</summary>
                      <ul>
                        {detail.resultFields.map((field) => (
                          <li key={field.name}>
                            <code>{field.name}</code>
                            <span>{field.desc || '—'}</span>
                            {field.sample ? <em>样例：{field.sample}</em> : null}
                          </li>
                        ))}
                      </ul>
                    </details>
                  ) : null}

                  <div className="qb-actions">
                    <code className="qb-request-tag">MCP · queryData · {detail.apiName || selectedApi.apiName}</code>
                    <div className="qb-actions-buttons">
                      <Button variant="secondary" size="md" type="button" disabled={running} onClick={resetValues}>
                        重置参数
                      </Button>
                      <Button variant="primary" size="md" type="submit" loading={running} data-testid="qb-run-query">
                        查询数据
                      </Button>
                    </div>
                  </div>
                </form>
                <div className="qb-result-wrap">
                  <ResultPanel result={result} running={running} />
                </div>
              </>
            ) : null}
          </Card>

          <HistoryCard items={history} />
        </section>
      </div>
    </div>
  );
}

export default definePlugin({
  panels: {
    console: QeubeeWorkspace,
  },
});
