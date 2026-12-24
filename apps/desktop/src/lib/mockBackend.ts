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
  NetworkProvider,
  NetworkSecretStatus,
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
  networkSecrets: Record<string, Record<string, string>>;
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
    networkSecrets: {},
    nextLogId: 1,
    startedAt: nowIso(),
  };
}

function loadDb(): MockDb {
  try {
    const raw = localStorage.getItem(STORAGE_KEY);
    if (raw) {
      const parsed = JSON.parse(raw) as MockDb;
      if (parsed && typeof parsed === 'object' && Array.isArray(parsed.records)) {
        if (!parsed.networkSecrets || typeof parsed.networkSecrets !== 'object') parsed.networkSecrets = {};
        return parsed;
      }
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

const MOCK_DAY = 86400000;
const MOCK_NOW = Date.UTC(2026, 11, 21, 7, 0, 0);

function mockSecretStatuses(secrets: Record<string, Record<string, string>>): NetworkSecretStatus[] {
  const fuyao = secrets.fuyao ?? {};
  const ifind = secrets.ifind ?? {};
  const qeubee = secrets.qeubee ?? {};
  return [
    {
      provider: 'fuyao',
      configured: Boolean(fuyao.apiKey),
      fields: { apiKey: Boolean(fuyao.apiKey) },
    },
    {
      provider: 'ifind',
      configured: Boolean(ifind.refreshToken || ifind.accessToken),
      fields: { refreshToken: Boolean(ifind.refreshToken), accessToken: Boolean(ifind.accessToken) },
    },
    {
      provider: 'qeubee',
      configured: Boolean(qeubee.accessKey || qeubee.accessToken),
      fields: { accessKey: Boolean(qeubee.accessKey), accessToken: Boolean(qeubee.accessToken) },
    },
    {
      provider: 'chinabond',
      configured: true,
      fields: {},
    },
    {
      provider: 'shch',
      configured: true,
      fields: {},
    },
  ];
}

function mockFuyaoData(path: string): unknown {
  const [route, rawQuery = ''] = path.split('?');
  const query = new URLSearchParams(rawQuery);
  const codes = (query.get('thscodes') ?? query.get('thscode') ?? '')
    .split(',')
    .map((value) => value.trim())
    .filter(Boolean);
  const firstCode = codes[0] ?? '511010.SH';
  const etfs = [
    { thscode: '511010.SH', ticker: '511010', name: '国债ETF国泰', asset_type: 'fund-etf' },
    { thscode: '511020.SH', ticker: '511020', name: '国债ETF平安', asset_type: 'fund-etf' },
    { thscode: '511090.SH', ticker: '511090', name: '30年国债ETF鹏扬', asset_type: 'fund-etf' },
    { thscode: '511130.SH', ticker: '511130', name: '30年国债ETF博时', asset_type: 'fund-etf' },
  ];
  const makeBars = (count: number, base: number, start = MOCK_NOW - count * MOCK_DAY) =>
    Array.from({ length: count }, (_, index) => ({
      timestamp: start + index * MOCK_DAY,
      date_ms: start + index * MOCK_DAY,
      open_price: Number((base + Math.sin(index / 8) * 0.8 + index * 0.004).toFixed(3)),
      high_price: Number((base + 0.35 + Math.sin(index / 8) * 0.8 + index * 0.004).toFixed(3)),
      low_price: Number((base - 0.35 + Math.sin(index / 8) * 0.8 + index * 0.004).toFixed(3)),
      close_price: Number((base + Math.sin(index / 8) * 0.8 + index * 0.004).toFixed(3)),
      volume: 1200 + index * 31,
      turnover: 130000000 + index * 3700000,
      open_interest: 1380 + index * 17,
    }));

  if (route === '/api/meta/tickers/search') {
    const assetType = query.get('asset_type') ?? '';
    if (assetType === 'fund-etf') return { items: etfs, total: etfs.length };
    if (assetType === 'a-share') {
      const q = query.get('q') ?? '';
      return { items: q === '万科A' ? [] : [{ thscode: '000002.SZ', name: '万科Ａ', asset_type: 'a-share' }], total: 1 };
    }
    if (assetType === 'a-share-index') return { items: [{ thscode: '000012.SH', name: '国债指数' }], total: 1 };
    if (assetType === 'futures') {
      return {
        items: ['T2703.CFE', 'T2706.CFE', 'TF2703.CFE', 'TS2703.CFE', 'TL2703.CFE'].map((thscode, index) => ({
          thscode,
          name: ['十年国债2703', '十年国债2706', '五年国债2703', '二年国债2703', '三十年国债2703'][index],
        })),
        total: 5,
      };
    }
    return { items: etfs, total: etfs.length };
  }
  if (route === '/api/futures/contracts/detail') {
    return {
      timestamp: MOCK_NOW,
      thscode: firstCode,
      ticker: firstCode.split('.')[0],
      name: firstCode.startsWith('T2703') ? '十年国债2703' : `${firstCode.split('.')[0]} 国债期货`,
      variety_code: firstCode.slice(0, 2),
      variety_name: '国债期货',
      exchange_code: 'CFFEX',
      list_date: '2026-06-15',
      last_trade_date: '2027-03-12',
      last_delivery_date: '2027-03-17',
    };
  }
  if (route === '/api/futures/prices/daily') {
    const bars = makeBars(100, 110.15);
    return { timestamp: MOCK_NOW, thscode: firstCode, interval: '1d', item: bars };
  }
  if (route === '/api/futures/prices/intraday') {
    const points = Array.from({ length: 256 }, (_, index) => ({
      timestamp: MOCK_NOW - 5 * 3600000 + index * 300000,
      price: Number((110.5 + Math.sin(index / 16) * 0.08).toFixed(3)),
      volume: 200 + index * 4,
      turnover: 120000000 + index * 1800000,
    }));
    return { timestamp: MOCK_NOW, thscode: firstCode, date: '2026-12-21', session: 'intraday', item: points };
  }
  if (route === '/api/a-share-index/prices/snapshot') {
    const refs: Record<string, Record<string, unknown>> = {
      '000012.SH': { last_price: 233.68, price_change_ratio_pct: 0, turnover: 174705070000, open_price: 233.72, high_price: 233.74, low_price: 233.65 },
      '000001.SH': { last_price: 3624.26, price_change_ratio_pct: 0.124871, turnover: 616421180000, open_price: 3613.73, high_price: 3635.61, low_price: 3613.73 },
      '000300.SH': { last_price: 3987.46, price_change_ratio_pct: -0.081189, turnover: 340187740000, open_price: 3989.07, high_price: 4007.47, low_price: 3984.25 },
    };
    return {
      timestamp: MOCK_NOW,
      total: codes.length,
      item: codes.map((thscode) => ({ thscode, ...(refs[thscode] ?? refs['000300.SH']) })),
    };
  }
  if (route === '/api/a-share-index/prices/historical') {
    const bars = makeBars(242, 3820, MOCK_NOW - 242 * MOCK_DAY);
    return { timestamp: MOCK_NOW, thscode: firstCode, interval: '1d', adjust: null, item: bars };
  }
  if (route === '/api/fund/market/snapshot') {
    const refs: Record<string, Record<string, unknown>> = {
      '511010.SH': { last_price: 141.922, price_change_ratio_pct: -0.064079, turnover: 2357208500, turnover_ratio_pct: 21.35321 },
      '511020.SH': { last_price: 120.353, price_change_ratio_pct: -0.101266, turnover: 3334037900, turnover_ratio_pct: 45.280419 },
      '511090.SH': { last_price: 123.785, price_change_ratio_pct: -0.141175, turnover: 4503629700, turnover_ratio_pct: 10.17753 },
      '511130.SH': { last_price: 132.164, price_change_ratio_pct: -0.230064, turnover: 3906120000, turnover_ratio_pct: 8.9 },
    };
    return {
      timestamp: MOCK_NOW,
      item: (codes.length ? codes : ['511010.SH']).map((thscode) => ({ thscode, ...(refs[thscode] ?? refs['511010.SH']) })),
    };
  }
  if (route === '/api/fund/market/historical') {
    return { timestamp: MOCK_NOW, thscode: firstCode, adjust: null, interval: '1d', item: makeBars(242, 138.1) };
  }
  if (route === '/api/fund/profile/detail') {
    return {
      timestamp: MOCK_NOW,
      item: [
        {
          thscode: firstCode,
          ticker: firstCode.split('.')[0],
          fund_name: firstCode === '511010.SH' ? '国债ETF国泰' : firstCode,
          mgmt_name: '国泰基金管理有限公司',
          manager_name: '王振扬',
          fund_scale: 11042405431.9,
          unit_nav: 142.013,
          estab_date: Date.UTC(2013, 2, 5),
          manager_info: [{ manager_name: '王振扬', tenure_days: 676, tenure_return_pct: 3.55 }],
        },
      ],
    };
  }
  if (route === '/api/fund/performance/nav') {
    const item = Array.from({ length: 60 }, (_, index) => ({
      nav_date: MOCK_NOW - (59 - index) * MOCK_DAY,
      unit_nav: Number((139.4 + index * 0.044 + Math.sin(index / 6) * 0.02).toFixed(3)),
      adj_nav: Number((1.45 + index * 0.0005 + Math.sin(index / 6) * 0.0002).toFixed(4)),
    }));
    return { timestamp: MOCK_NOW, thscode: firstCode, item };
  }
  if (route === '/api/fund/performance/returns') {
    return {
      timestamp: MOCK_NOW,
      item: [{ thscode: firstCode, return_month: 0.48, return_tmonth: 0.97, return_year: 2.87, return_tyear: 10.12, rank_year: 516, rank_total_year: 755 }],
    };
  }
  if (route === '/api/fund/performance/drawdowns') {
    return { timestamp: MOCK_NOW, item: [{ thscode: firstCode, week: 0.0837, month: 0.0837, tmonth: 0.1739, year: 0.3323, now: 5.0494 }] };
  }
  if (route === '/api/fund/portfolio/asset-allocation') {
    return {
      timestamp: MOCK_NOW,
      item: [{ report_date_ms: null, stock_ratio_pct: 0, bond_ratio_pct: 98.16, deposit_ratio_pct: 1.84, other_ratio_pct: 0.01 }],
    };
  }
  if (route === '/api/fund/portfolio/bond-report-dates') {
    return {
      item: [
        { report_type: 'quarter', report_type_name: '季度', start_date_ms: Date.UTC(2026, 6, 1), end_date_ms: Date.UTC(2026, 8, 30) },
        { report_type: 'quarter', report_type_name: '季度', start_date_ms: Date.UTC(2026, 3, 1), end_date_ms: Date.UTC(2026, 5, 30) },
      ],
    };
  }
  if (route === '/api/fund/portfolio/bond-history') {
    return {
      timestamp: MOCK_NOW,
      thscode: firstCode,
      report: 'quarter@2026-09-30',
      item: [
        { thscode: '019834', name: '26国债08', asset_type: 'bond', hold_ratio: 26.72, rank: 1, end_date_ms: Date.UTC(2026, 8, 30) },
        { thscode: '019848', name: '26国债15', asset_type: 'bond', hold_ratio: 23.3, rank: 2, end_date_ms: Date.UTC(2026, 8, 30) },
        { thscode: 'E01508', name: '26附息国债15', asset_type: 'bond', hold_ratio: 14.92, rank: 3, end_date_ms: Date.UTC(2026, 8, 30) },
        { thscode: 'D90677', name: '26附息国债08', asset_type: 'bond', hold_ratio: 11.6, rank: 4, end_date_ms: Date.UTC(2026, 8, 30) },
        { thscode: '019829', name: '26国债03', asset_type: 'bond', hold_ratio: 4.71, rank: 5, end_date_ms: Date.UTC(2026, 8, 30) },
      ],
    };
  }
  if (route === '/api/a-share/prices/snapshot') {
    return {
      timestamp: MOCK_NOW,
      total: 1,
      item: [{ thscode: firstCode || '000002.SZ', last_price: 2.96, price_change_ratio_pct: -0.671141, turnover: 410687800 }],
    };
  }
  if (route === '/api/a-share/financials/indicators') {
    return {
      thscode: firstCode || '000002.SZ',
      report: query.get('report') ?? '2025-4',
      abilityCount: 5,
      indicators: [
        { id: 'calculate_operating_income_yoy_growth_ratio', value: '-31.97879000' },
        { id: 'calculate_operating_profit_yoy_growth_ratio', value: '-55.55026100' },
        { id: 'total_assets_growth_ratio', value: '-20.6519' },
        { id: 'calculate_parent_holder_net_profit_yoy_growth_ratio', value: '-78.97995500' },
        { id: 'total_assets_net_ratio', value: '-7.9597' },
      ],
    };
  }
  if (route === '/api/news/notice/list') {
    const notices = [
      {
        seq: '60790981',
        title: '万科A：关于在交易商协会披露《关于召开万科企业股份有限公司2022年度第五期中期票据2026年第二次持有人会议的公告》的提示性公告',
        date: '2026-12-08',
        time: '1.796659329790981E9',
        pc_url: 'http://news.10jqka.com.cn/field/sn/20261208/60790981.shtml',
      },
      { seq: '60748605', title: '万科A：关于按照《香港上市规则》公布2026年11月证券变动月报表的公告', date: '2026-12-03', time: '1.796227379748605E9' },
      { seq: '60715475', title: '万科A：关于为银行贷款事项提供担保的公告', date: '2026-12-01', time: '1.796054502715475E9' },
    ];
    return { items: notices, item: notices, next: '1.796054502715475E9' };
  }
  if (route === '/api/news/flash/list') {
    return {
      items: [
        { seq: '683105651', title: '公告快讯：万科A 披露中期票据持有人会议提示性公告' },
        { seq: '683105617', title: '公告快讯：上海电气披露子公司进入破产程序公告' },
      ],
      item: [{ seq: '683105651', title: '公告快讯：万科A 披露中期票据持有人会议提示性公告' }],
    };
  }
  if (route === '/api/news/notice/detail') {
    return {
      seq: query.get('seq') ?? '60790981',
      title: '万科A：关于在交易商协会披露《关于召开万科企业股份有限公司2022年度第五期中期票据2026年第二次持有人会议的公告》的提示性公告',
      summary: '',
      pc_url: 'http://news.10jqka.com.cn/field/sn/20261208/60790981.shtml',
    };
  }
  return { mock: true, path };
}

function mockFuyaoBody(path: string): JsonValue {
  return { code: 0, message: 'success', data: mockFuyaoData(path) as JsonValue, request_id: 'preview-mock' };
}

function mockIFindBody(endpoint: string, payload: Record<string, JsonValue>): JsonValue {
  const codes = String(payload.codes ?? '').split(',').map((item) => item.trim()).filter(Boolean);
  const firstCode = codes[0] ?? '019834.SH';
  const times = ['2026-06-23', '2026-06-24', '2026-06-25', '2026-06-26', '2026-06-27'];
  if (endpoint === 'cmd_history_quotation') {
    const indicators = String(payload.indicators ?? 'close').split(',').map((item) => item.trim()).filter(Boolean);
    const table: Record<string, JsonValue> = {};
    for (const indicator of indicators) {
      if (indicator === 'yieldMaturity') table[indicator] = [1.79, 1.8, 1.81, 1.8, 1.82];
      else if (indicator === 'remainingTerm') table[indicator] = [8.71, 8.7, 8.69, 8.68, 8.67];
      else if (indicator === 'modifiedDuration') table[indicator] = [7.92, 7.91, 7.9, 7.89, 7.88];
      else if (indicator === 'convexity') table[indicator] = [67.4, 67.3, 67.2, 67.1, 67.0];
      else if (indicator === 'close') table[indicator] = [99.82, 99.91, 100.05, 100.11, 100.24];
      else table[indicator] = [10, 11, 12, 11, 13];
    }
    return { errorcode: 0, errmsg: 'success', dataVol: indicators.length * 5, tables: [{ thscode: firstCode, time: times, table }] };
  }
  if (endpoint === 'basic_data_service') {
    const rows = Array.isArray(payload.indipara) ? (payload.indipara as Array<Record<string, JsonValue>>) : [];
    const indicator = String(rows[0]?.indicator ?? 'ths_roe_stock');
    const value = indicator.includes('roe') ? 12.34 : 5.67;
    return {
      errorcode: 0,
      errmsg: 'success',
      dataVol: 1,
      tables: [{ thscode: firstCode, table: { [indicator]: [value] } }],
    };
  }
  if (endpoint === 'date_sequence') {
    return {
      errorcode: 0,
      errmsg: 'success',
      dataVol: 5,
      tables: [{ thscode: firstCode, table: { ths_close_price_stock: [99.82, 99.91, 100.05, 100.11, 100.24] }, time: times }],
    };
  }
  if (endpoint === 'real_time_quotation') {
    return {
      errorcode: 0,
      errmsg: 'success',
      dataVol: 4,
      tables: [{ thscode: firstCode, table: { latest: [100.24], open: [99.82], high: [100.31], low: [99.77], volume: [1240000] } }],
    };
  }
  if (endpoint === 'edb_service') {
    const ids = String(payload.indicators ?? 'M001620326').split(',').map((item) => item.trim()).filter(Boolean);
    return {
      errorcode: 0,
      errmsg: 'success',
      dataVol: ids.length * 4,
      tables: ids.map((id, index) => ({
        indicator: id,
        time: ['2026-09', '2026-10', '2026-11', '2026-12'],
        table: { [id]: index === 0 ? [1.72, 1.7, 1.69, 1.71] : [4.8, 4.9, 4.95, 5.02] },
      })),
    };
  }
  if (endpoint === 'data_pool') {
    const outputs = String(payload.outputpara ?? 'p03341_f001:Y,p03341_f002:Y').split(',').map((item) => item.split(':')[0] ?? '').filter(Boolean);
    const table: Record<string, JsonValue> = {};
    outputs.forEach((field, index) => { table[field] = index === 0 ? ['2026-12-21', '2026-12-20'] : ['REIT-A', 'REIT-B']; });
    return { errorcode: 0, errmsg: 'success', dataVol: 2, tables: [table] };
  }
  if (endpoint === 'fund_valuation') {
    return {
      errorcode: 0,
      errmsg: 'success',
      dataVol: 3,
      tables: [{ thscode: firstCode || '000003.OF', table: { realTimeValuation: [1.2384], changeRatioValuation: [0.12], Deviation30TDays: [0.08] }, time: ['2026-12-21 14:45:00'] }],
    };
  }
  return { errorcode: 0, errmsg: 'success', dataVol: 0, tables: [] };
}

function qbParam(
  paramName: string,
  paramDesc: string,
  paramType: string,
  required: boolean,
  defaultValue: string,
  paramSample: string,
  paramGroup: string,
): Record<string, JsonValue> {
  return {
    paramName,
    paramDesc,
    paramType,
    isNullAble: !required,
    defaultValue,
    paramSample,
    paramGroup,
  };
}

function qbField(fieldName: string, fieldDesc: string, sampleValue: string): Record<string, JsonValue> {
  return { fieldName, fieldDesc, sampleValue };
}

function mockQeubeeApis(): Array<Record<string, JsonValue>> {
  return [
    { apiName: 'bond_basic_info', apiDesc: '债券基本信息：发行人、品种、评级与到期日' },
    { apiName: 'primary_bond_issuance', apiDesc: '一级发行：新债计划发行量、询价区间与评级' },
    { apiName: 'bond_market_sentiment', apiDesc: '债市舆情：公告与新闻情绪摘要' },
    { apiName: 'macro_indicators', apiDesc: '宏观指标：CPI、PPI、PMI 等时间序列' },
    { apiName: 'trading_calendar', apiDesc: '交易日历：银行间与交易所开市安排' },
    { apiName: 'bill_issuance', apiDesc: '票据发行：承兑与贴现发行明细' },
  ];
}

function mockQeubeeDetail(apiName: string): Record<string, JsonValue> | null {
  if (apiName === 'bond_basic_info') {
    return {
      apiName,
      apiDesc: '债券基本信息',
      params: [
        qbParam('bondCode', '银行间或交易所债券代码，例如 250210.IB', 'string', true, '', '250210.IB', '标的'),
        qbParam('includeRating', '是否返回外部评级信息', 'boolean', false, 'true', 'true', '选项'),
      ],
      resultFields: [
        qbField('bondCode', '债券代码', '250210.IB'),
        qbField('bondName', '债券简称', '26附息国债10'),
        qbField('issuer', '发行人', '财政部'),
        qbField('bondType', '债券品种', '国债'),
        qbField('rating', '债项评级', 'AAA'),
        qbField('maturityDate', '到期日', '2031-12-15'),
      ],
    };
  }
  if (apiName === 'primary_bond_issuance') {
    return {
      apiName,
      apiDesc: '一级发行明细',
      params: [
        qbParam('startDate', '起始日期，格式 YYYY-MM-DD', 'string', true, '', '2026-12-01', '时间'),
        qbParam('endDate', '结束日期，格式 YYYY-MM-DD', 'string', true, '', '2026-12-31', '时间'),
        qbParam('bondType', '债券品种筛选，留空返回全部', 'string', false, '全部', '全部', '筛选'),
      ],
      resultFields: [
        qbField('bondCode', '债券代码', '250215.IB'),
        qbField('bondName', '债券简称', '26附息国债15'),
        qbField('issueDate', '发行日期', '2026-12-18'),
        qbField('planAmount', '计划发行量（亿元）', '580'),
        qbField('bidRange', '询价区间', '2.18%-2.32%'),
        qbField('rating', '债项评级', 'AAA'),
      ],
    };
  }
  if (apiName === 'bond_market_sentiment') {
    return {
      apiName,
      apiDesc: '债市舆情摘要',
      params: [
        qbParam('keyword', '舆情关键词', 'string', false, '利率债', '利率债', '筛选'),
        qbParam('days', '回看天数', 'integer', false, '7', '7', '时间'),
      ],
      resultFields: [
        qbField('date', '日期', '2026-12-19'),
        qbField('title', '标题', '资金面均衡偏松，长端收益率窄幅震荡'),
        qbField('source', '来源', 'qeubee 舆情'),
        qbField('sentiment', '情绪', '中性'),
      ],
    };
  }
  if (apiName === 'macro_indicators') {
    return {
      apiName,
      apiDesc: '宏观指标序列',
      params: [
        qbParam('indicator', '指标名称，例如 CPI同比、PPI同比、制造业PMI', 'string', true, '', 'CPI同比', '指标'),
        qbParam('periods', '返回最近期数', 'integer', false, '3', '3', '时间'),
      ],
      resultFields: [
        qbField('period', '统计期', '2026-11'),
        qbField('indicator', '指标', 'CPI同比'),
        qbField('value', '数值', '0.4'),
        qbField('unit', '单位', '%'),
        qbField('releaseDate', '发布日期', '2026-12-10'),
      ],
    };
  }
  if (apiName === 'trading_calendar') {
    return {
      apiName,
      apiDesc: '交易日历',
      params: [
        qbParam('market', '市场名称，例如 银行间 / 上交所 / 深交所', 'string', false, '银行间', '银行间', '筛选'),
        qbParam('year', '年份', 'integer', false, '2026', '2026', '时间'),
      ],
      resultFields: [
        qbField('date', '日期', '2026-12-21'),
        qbField('market', '市场', '银行间'),
        qbField('isTradingDay', '是否交易日', 'true'),
        qbField('note', '备注', '正常交易'),
      ],
    };
  }
  if (apiName === 'bill_issuance') {
    return {
      apiName,
      apiDesc: '票据发行明细',
      params: [
        qbParam('startDate', '起始日期', 'string', true, '', '2026-12-01', '时间'),
        qbParam('endDate', '结束日期', 'string', false, '2026-12-31', '2026-12-31', '时间'),
      ],
      resultFields: [
        qbField('billCode', '票据代码', 'B20261218001'),
        qbField('issuer', '承兑人', '示例银行'),
        qbField('issueDate', '发行日', '2026-12-18'),
        qbField('amount', '发行金额（亿元）', '12.5'),
        qbField('rate', '参考利率（%）', '1.68'),
        qbField('tenorDays', '期限（天）', '180'),
      ],
    };
  }
  return null;
}

function mockQeubeeTools(): JsonValue {
  const objectSchema = { type: 'object', additionalProperties: true };
  return [
    {
      name: 'listAvailableApis',
      description: '列出当前用户已授权的 qeubee 数据 API',
      inputSchema: { type: 'object', properties: {} },
    },
    {
      name: 'getApiDetail',
      description: '获取指定 API 的入参和出参定义',
      inputSchema: { type: 'object', properties: { apiName: { type: 'string' } }, required: ['apiName'] },
    },
    {
      name: 'queryData',
      description: '按实际参数查询指定 API 的数据',
      inputSchema: {
        type: 'object',
        properties: { apiName: { type: 'string' }, params: objectSchema },
        required: ['apiName', 'params'],
      },
    },
  ];
}

function mockQeubeeQuery(apiName: string, args: Record<string, JsonValue>): Array<Record<string, JsonValue>> {
  const text = (key: string, fallback: string) => {
    const value = args[key];
    return value === undefined || value === null || value === '' ? fallback : String(value);
  };
  if (apiName === 'bond_basic_info') {
    const code = text('bondCode', '250210.IB');
    return [
      { bondCode: code, bondName: '26附息国债10', issuer: '财政部', bondType: '国债', rating: 'AAA', maturityDate: '2031-12-15' },
      { bondCode: code.replace(/\.\d+$/, '.SH'), bondName: '26附息国债10', issuer: '财政部', bondType: '国债', rating: 'AAA', maturityDate: '2031-12-15' },
    ];
  }
  if (apiName === 'primary_bond_issuance') {
    return [
      { bondCode: '250215.IB', bondName: '26附息国债15', issueDate: text('startDate', '2026-12-01'), planAmount: '580', bidRange: '2.18%-2.32%', rating: 'AAA' },
      { bondCode: '250216.IB', bondName: '26国开债12', issueDate: '2026-12-19', planAmount: '210', bidRange: '1.92%-2.08%', rating: 'AAA' },
      { bondCode: '250217.IB', bondName: '26农发债09', issueDate: '2026-12-20', planAmount: '150', bidRange: '1.98%-2.15%', rating: 'AAA' },
    ];
  }
  if (apiName === 'bond_market_sentiment') {
    return [
      { date: '2026-12-19', title: `${text('keyword', '利率债')}：资金面均衡偏松，长端收益率窄幅震荡`, source: 'qeubee 舆情', sentiment: '中性' },
      { date: '2026-12-18', title: '一级发行需求稳定，机构配置盘仍偏谨慎', source: 'qeubee 舆情', sentiment: '偏多' },
    ];
  }
  if (apiName === 'macro_indicators') {
    const indicator = text('indicator', 'CPI同比');
    const value = indicator.includes('PMI') ? '49.8' : indicator.includes('PPI') ? '-2.1' : '0.4';
    const unit = indicator.includes('PMI') ? '' : '%';
    return ['2026-09', '2026-10', '2026-11'].map((period) => ({
      period,
      indicator,
      value,
      unit,
      releaseDate: `${period}-10`,
    }));
  }
  if (apiName === 'trading_calendar') {
    const market = text('market', '银行间');
    return [
      { date: '2026-12-21', market, isTradingDay: true, note: '正常交易' },
      { date: '2026-12-22', market, isTradingDay: true, note: '正常交易' },
      { date: '2026-01-01', market, isTradingDay: false, note: '元旦休市' },
    ];
  }
  if (apiName === 'bill_issuance') {
    return [
      { billCode: 'B20261218001', issuer: '示例银行', issueDate: text('startDate', '2026-12-01'), amount: '12.5', rate: '1.68', tenorDays: 180 },
      { billCode: 'B20261219002', issuer: '示例农商行', issueDate: '2026-12-19', amount: '3.2', rate: '1.75', tenorDays: 90 },
    ];
  }
  return [];
}

function mockQeubeeToolCall(name: string, args: Record<string, JsonValue>): JsonValue {
  const textResult = (value: JsonValue, withStructured = false): JsonValue => {
    const body: Record<string, JsonValue> = {
      isError: false,
      content: [{ type: 'text', text: JSON.stringify(value) }],
    };
    if (withStructured) body.structuredContent = value;
    return body;
  };
  const errorResult = (message: string): JsonValue => ({
    isError: true,
    content: [{ type: 'text', text: message }],
  });
  if (name === 'listAvailableApis') {
    return textResult({ apis: mockQeubeeApis(), total: mockQeubeeApis().length }, true);
  }
  if (name === 'getApiDetail') {
    const apiName = typeof args.apiName === 'string' ? args.apiName : '';
    const detail = mockQeubeeDetail(apiName);
    if (!detail) return errorResult(`API 不存在或当前账号未授权：${apiName}`);
    return textResult(detail, true);
  }
  if (name === 'queryData') {
    const apiName = typeof args.apiName === 'string' ? args.apiName : '';
    if (!mockQeubeeApis().some((item) => item.apiName === apiName)) {
      return errorResult(`API 不存在或当前账号未授权：${apiName}`);
    }
    const params = args.params && typeof args.params === 'object' && !Array.isArray(args.params)
      ? (args.params as Record<string, JsonValue>)
      : {};
    const rows = mockQeubeeQuery(apiName, params);
    return textResult({ apiName, count: rows.length, rows });
  }
  return errorResult(`MCP 工具不存在：${name}`);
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
        appVersion: '0.2.2',
        kernelVersion: '0.2.0',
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

    async networkSecretStatus() {
      return mockSecretStatuses(db.networkSecrets);
    },
    async networkSecretSet(provider, field, value) {
      const fields: Record<NetworkProvider, string[]> = {
        fuyao: ['apiKey'],
        ifind: ['refreshToken', 'accessToken'],
        qeubee: ['accessKey', 'accessToken'],
        chinabond: [],
        shch: [],
      };
      if (!fields[provider]?.includes(field)) fail('validation_error', '不支持的凭据字段');
      const clean = value.trim();
      if (clean.length < 8 || clean.length > 4096) fail('validation_error', '凭据格式不正确');
      db.networkSecrets[provider] = { ...(db.networkSecrets[provider] ?? {}), [field]: clean };
      appendLog({
        level: 'info',
        source: 'kernel.network',
        event: 'network.secret.saved',
        message: `凭据已保存到预览内存：${provider}/${field}（不记录明文）`,
        detail: { provider, field },
      });
      persist();
      return mockSecretStatuses(db.networkSecrets);
    },
    async networkSecretClear(provider, field) {
      const current = db.networkSecrets[provider] ?? {};
      if (field) delete current[field];
      if (!field) db.networkSecrets[provider] = {};
      else db.networkSecrets[provider] = current;
      persist();
      return mockSecretStatuses(db.networkSecrets);
    },
    async networkRequest(request) {
      if (request.provider === 'chinabond' || request.provider === 'shch') {
        fail('network_unavailable', '浏览器预览模式不连接官方站，请使用桌面版获取实时公开数据');
      }
      const status = mockSecretStatuses(db.networkSecrets).find((item) => item.provider === request.provider);
      if (!status?.configured) {
        const missing =
          request.provider === 'fuyao'
            ? '尚未保存 Fuyao API Key'
            : request.provider === 'ifind'
              ? '尚未保存 iFinD Token'
              : '尚未保存 QB MCP 凭据';
        fail('secret_missing', missing);
      }
      await new Promise((resolve) => window.setTimeout(resolve, 140));
      if (request.provider === 'fuyao') {
        const path = request.path ?? '';
        if (!path.startsWith('/api/')) fail('validation_error', 'Fuyao 请求路径不在白名单内');
        return { status: 200, ok: true, body: mockFuyaoBody(path) };
      }
      if (request.provider === 'qeubee') {
        const action = request.endpoint ?? '';
        if (action === 'connect') {
          const body: JsonValue = { connected: true, protocolVersion: '2025-03-26', hasSession: true };
          return { status: 200, ok: true, body };
        }
        if (action === 'list_tools') {
          const body: JsonValue = { tools: mockQeubeeTools() };
          return { status: 200, ok: true, body };
        }
        if (action === 'call_tool') {
          const payload = request.payload ?? {};
          const name = typeof payload.name === 'string' ? payload.name : '';
          const args = payload.arguments && typeof payload.arguments === 'object' && !Array.isArray(payload.arguments)
            ? (payload.arguments as Record<string, JsonValue>)
            : {};
          const body: JsonValue = mockQeubeeToolCall(name, args);
          return { status: 200, ok: true, body };
        }
        fail('validation_error', '不支持的 qeubee MCP 动作');
      }
      const endpoint = request.endpoint ?? '';
      if (!endpoint) fail('validation_error', '缺少 iFinD endpoint');
      return { status: 200, ok: true, body: mockIFindBody(endpoint, request.payload ?? {}) };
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
        currentVersion: currentVersion ?? '0.2.2',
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
