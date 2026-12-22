import { useCallback, useEffect, useMemo, useRef, useState, type ReactNode } from 'react';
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
  EmptyState,
  Field,
  HelpTip,
  Icon,
  Input,
  PageHeader,
  SegmentedControl,
  Select,
  Textarea,
} from '@workbench/ui';

/* ────────────────────────────── 类型与通用工具 ────────────────────────────── */

type Provider = 'fuyao' | 'ifind';

interface Fact {
  label: string;
  value: string;
  hint?: string;
}

interface ResultTable {
  columns: string[];
  rows: string[][];
}

interface RunResult {
  ok: boolean;
  title: string;
  subtitle?: string;
  facts: Fact[];
  table?: ResultTable;
  notes?: string[];
  raw?: unknown;
  error?: string;
  elapsedMs?: number;
}

interface HistoryItem {
  id: string;
  provider: Provider;
  presetId: string;
  title: string;
  ok: boolean;
  facts: Fact[];
  durationMs: number;
  createdAt: string;
}

interface PresetValues {
  [key: string]: string;
  code: string;
  indicators: string;
  startDate: string;
  endDate: string;
  indicator: string;
  indicatorParam: string;
  reportname: string;
  sdate: string;
  edate: string;
  outputpara: string;
  codes: string;
  onlyLastest: string;
  query: string;
  report: string;
  days: string;
}

type FieldValues = PresetValues;

interface FieldDef {
  key: string;
  label: string;
  defaultValue: string | (() => string);
  placeholder?: string;
  help?: string;
  wide?: boolean;
}

interface FuyaoPreset {
  id: string;
  title: string;
  kicker: string;
  tagline: string;
  hint: string;
  requestLabel: string;
  fields: FieldDef[];
  execute: (ctx: PluginContext, values: FieldValues) => Promise<Omit<RunResult, 'elapsedMs' | 'title'>>;
}

interface IFindPreset {
  id: string;
  title: string;
  kicker: string;
  tagline: string;
  hint: string;
  endpoint: string;
  gateway: 'quant' | 'ft';
  fields: FieldDef[];
  build: (values: FieldValues) => JsonObject;
  notes: string[];
}

const DAY_MS = 86_400_000;
const enc = (value: string) => encodeURIComponent(value);

function isoDate(offsetDays = 0): string {
  const date = new Date(Date.now() + offsetDays * DAY_MS);
  const year = date.getFullYear();
  const month = String(date.getMonth() + 1).padStart(2, '0');
  const day = String(date.getDate()).padStart(2, '0');
  return `${year}-${month}-${day}`;
}

function compactDate(value = new Date()): string {
  return `${value.getFullYear()}${String(value.getMonth() + 1).padStart(2, '0')}${String(value.getDate()).padStart(2, '0')}`;
}

function errorText(error: unknown): string {
  if (error instanceof Error) return error.message;
  if (error && typeof error === 'object' && 'message' in error) return String((error as { message: unknown }).message);
  return String(error);
}

function dateText(ms: unknown): string {
  const numeric = typeof ms === 'number' ? ms : Number(ms);
  if (!Number.isFinite(numeric) || numeric <= 0) return '—';
  try {
    const parts = new Intl.DateTimeFormat('en-US', { timeZone: 'Asia/Shanghai', year: 'numeric', month: '2-digit', day: '2-digit' }).formatToParts(new Date(numeric));
    const pick = (type: string) => parts.find((part) => part.type === type)?.value ?? '';
    const text = `${pick('year')}-${pick('month')}-${pick('day')}`;
    return /^\d{4}-\d{2}-\d{2}$/.test(text) ? text : '—';
  } catch {
    return '—';
  }
}

function clockText(iso: string): string {
  const date = new Date(iso);
  if (Number.isNaN(date.getTime())) return iso;
  return new Intl.DateTimeFormat('zh-CN', { month: '2-digit', day: '2-digit', hour: '2-digit', minute: '2-digit', hour12: false }).format(date);
}

function fmt(value: unknown, digits = 2): string {
  const numeric = typeof value === 'number' ? value : Number(value);
  if (!Number.isFinite(numeric)) return value === null || value === undefined || value === '' ? '—' : String(value);
  return numeric.toLocaleString('zh-CN', { minimumFractionDigits: 0, maximumFractionDigits: digits });
}

function pct(value: unknown, digits = 2): string {
  const numeric = typeof value === 'number' ? value : Number(value);
  if (!Number.isFinite(numeric)) return '—';
  const sign = numeric > 0 ? '+' : '';
  return `${sign}${numeric.toFixed(digits)}%`;
}

/** 不带正负号的百分比：用于占比、换手率、回撤幅度等水平量。 */
function ratio(value: unknown, digits = 2): string {
  const numeric = typeof value === 'number' ? value : Number(value);
  if (!Number.isFinite(numeric)) return '—';
  return `${numeric.toFixed(digits)}%`;
}

function money(value: unknown): string {
  const numeric = typeof value === 'number' ? value : Number(value);
  if (!Number.isFinite(numeric)) return '—';
  if (Math.abs(numeric) >= 100_000_000) return `${fmt(numeric / 100_000_000, 2)} 亿`;
  if (Math.abs(numeric) >= 10_000) return `${fmt(numeric / 10_000, 2)} 万`;
  return fmt(numeric, 0);
}

function cleanCode(value: string): string {
  return value.trim().toUpperCase();
}

function fieldDefaults(fields: FieldDef[]): FieldValues {
  const values: FieldValues = {} as FieldValues;
  for (const field of fields) {
    values[field.key] = typeof field.defaultValue === 'function' ? field.defaultValue() : field.defaultValue;
  }
  return values;
}

function asObject(value: unknown): Record<string, unknown> {
  return value && typeof value === 'object' && !Array.isArray(value) ? (value as Record<string, unknown>) : {};
}

function itemsOf(value: unknown): Array<Record<string, unknown>> {
  if (Array.isArray(value)) return value.filter((item): item is Record<string, unknown> => Boolean(item) && typeof item === 'object');
  const obj = asObject(value);
  for (const key of ['item', 'items']) {
    if (Array.isArray(obj[key])) return (obj[key] as unknown[]).filter((item): item is Record<string, unknown> => Boolean(item) && typeof item === 'object');
  }
  return [];
}

function parseStatus(statuses: NetworkSecretStatus[] | null, provider: Provider): NetworkSecretStatus | null {
  return statuses?.find((item) => item.provider === provider) ?? null;
}

async function loadHistory(ctx: PluginContext, provider: Provider): Promise<HistoryItem[]> {
  try {
    const records = await ctx.storage.list('runs', { limit: 40 });
    const mapped: HistoryItem[] = [];
    for (const record of records) {
      const data = asObject(record.data);
      if ((data.provider !== 'fuyao' && data.provider !== 'ifind') || data.provider !== provider) continue;
      if (typeof data.title !== 'string' || typeof data.presetId !== 'string') continue;
      const facts: Fact[] = Array.isArray(data.facts)
        ? (data.facts as unknown[]).map((item) => {
            const fact = asObject(item);
            return { label: String(fact.label ?? ''), value: String(fact.value ?? '') };
          }).filter((fact) => fact.label)
        : [];
      mapped.push({
        id: record.id,
        provider: data.provider,
        presetId: data.presetId,
        title: data.title,
        ok: data.ok !== false,
        facts,
        durationMs: Number(data.durationMs ?? 0),
        createdAt: String(data.createdAt ?? record.createdAt),
      });
    }
    return mapped.sort((a, b) => Date.parse(b.createdAt) - Date.parse(a.createdAt));
  } catch (error) {
    ctx.logger.warn('ths.history.load', `读取演练记录失败：${errorText(error)}`);
    return [];
  }
}

async function saveHistory(ctx: PluginContext, result: RunResult, provider: Provider, presetId: string, elapsedMs: number): Promise<void> {
  const data: JsonObject = {
    provider,
    presetId,
    title: result.title,
    ok: result.ok,
    facts: result.facts.map((fact) => ({ label: fact.label, value: fact.value, ...(fact.hint ? { hint: fact.hint } : {}) })) as unknown as JsonValue,
    durationMs: Math.round(elapsedMs),
    createdAt: new Date().toISOString(),
  };
  try {
    await ctx.storage.put('runs', null, data);
  } catch (error) {
    ctx.logger.warn('ths.history.save', `保存演练记录失败：${errorText(error)}`);
  }
}

function rawText(raw: unknown): string {
  try {
    const text = JSON.stringify(raw, null, 2);
    if (!text) return '';
    return text.length > 12_000 ? `${text.slice(0, 12_000)}\n…（已截断）` : text;
  } catch {
    return String(raw);
  }
}

/* ────────────────────────────── Fuyao REST 功能实例 ────────────────────────────── */

async function fuyaoGet(ctx: PluginContext, path: string): Promise<Record<string, unknown>> {
  if (!ctx.hasPermission('network')) throw new Error('尚未授予 network 权限，请在插件中心授权后重试');
  if (!path.startsWith('/api/')) throw new Error('请求路径不在白名单内');
  const response = await ctx.network.request({ provider: 'fuyao', path });
  const body = asObject(response.body);
  if (!response.ok || (typeof body.code === 'number' && body.code !== 0)) {
    throw new Error(`API ${body.code ?? response.status}：${String(body.message ?? '上游返回失败')}`);
  }
  return asObject(body.data ?? body);
}

const FUYAO_PRESETS: [FuyaoPreset, ...FuyaoPreset[]] = [
  {
    id: 'futures',
    title: '国债期货行情台',
    kicker: 'T / TF / TS / TL · 日 K · 分时 · 持仓',
    tagline: 'CFFEX 国债期货合约的日线、当前分时与持仓量；利率对冲最直接的每日观察窗口。',
    hint: '以 T2703.CFE 为例一次拉取合约、100 根日 K 与当日 256 个分时点。',
    requestLabel: 'futures/contracts/detail + prices/daily + prices/intraday',
    fields: [{ key: 'code', label: '国债期货合约（thscode）', defaultValue: 'T2703.CFE', placeholder: '例如 T2703.CFE、TF2703.CFE', help: '中金所国债期货代码：T 十年、TF 五年、TS 二年、TL 三十年。' }],
    execute: async (ctx, values) => {
      const code = cleanCode(values.code);
      if (!/^[A-Z]{1,3}[0-9]{3,4}\.CFE$/.test(code)) throw new Error('请输入规范的 CFFEX 国债期货代码，例如 T2703.CFE');
      const [detail, daily, intraday] = await Promise.all([
        fuyaoGet(ctx, `/api/futures/contracts/detail?thscode=${enc(code)}`),
        fuyaoGet(ctx, `/api/futures/prices/daily?thscode=${enc(code)}&time_period=day_1`),
        fuyaoGet(ctx, `/api/futures/prices/intraday?thscode=${enc(code)}&session=intraday&trade_date=0`),
      ]);
      const bars = itemsOf(daily);
      const last = bars[bars.length - 1] ?? {};
      const previous = bars[bars.length - 2] ?? {};
      const points = itemsOf(intraday);
      const dayChange = Number(last.close_price) && Number(previous.close_price) ? (Number(last.close_price) / Number(previous.close_price) - 1) * 100 : null;
      return {
        ok: true,
        subtitle: `${String(detail.variety_name ?? '国债期货')} · ${String(detail.last_trade_date ?? '最后交易日 —')}`,
        facts: [
          { label: '最新收盘', value: fmt(last.close_price, 3), hint: `上一交易日收盘 ${fmt(previous.close_price, 3)}` },
          { label: '日涨跌', value: dayChange === null ? '—' : pct(dayChange, 2), hint: '按相邻两根日 K 收盘价计算' },
          { label: '持仓量', value: fmt(last.open_interest, 0) },
          { label: '日 K 样本', value: `${bars.length} 根`, hint: '前复权口径与参数见原始 JSON' },
          { label: '当前分时', value: `${points.length} 点`, hint: String(intraday.date ?? '当日') },
          { label: '最新分时价', value: fmt(points[points.length - 1]?.price, 3) },
        ],
        table: {
          columns: ['日期', '开盘', '最高', '最低', '收盘', '成交量', '持仓量'],
          rows: bars.slice(-5).map((bar) => [dateText(bar.timestamp), fmt(bar.open_price, 3), fmt(bar.high_price, 3), fmt(bar.low_price, 3), fmt(bar.close_price, 3), fmt(bar.volume, 0), fmt(bar.open_interest, 0)]),
        },
        notes: ['日线只覆盖前 100 根样本；分时点是当前交易日快照合成，非逐笔或 Level-2。', '期货合约有到期日；使用前核对最后交易日与交割月。'],
        raw: { detail, daily: { ...daily, item: bars.slice(-12) }, intraday: { ...intraday, item: points.slice(-40) } },
      };
    },
  },
  {
    id: 'index',
    title: '国债指数与宽基',
    kicker: '000012.SH · 000300.SH · 风险偏好',
    tagline: '国债指数与主要宽基指数放在同一屏，比较利率情绪与风险资产的方向。',
    hint: '一次查国债指数、上证与沪深 300 快照，并补一段沪深 300 日线。',
    requestLabel: 'a-share-index/prices/snapshot + prices/historical',
    fields: [{ key: 'codes', label: '指数代码（逗号分隔）', defaultValue: '000012.SH,000300.SH', placeholder: '000012.SH,000001.SH,000300.SH', help: '国债指数代码为 000012.SH；宽基常用 000001.SH（上证）与 000300.SH（沪深 300）。' }],
    execute: async (ctx, values) => {
      const codes = values.codes.split(/[,，\s]+/).map(cleanCode).filter(Boolean);
      if (codes.length === 0) throw new Error('至少输入一个指数代码');
      const end = Date.now();
      const start = end - 365 * DAY_MS;
      const historyCode = codes.includes('000300.SH') ? '000300.SH' : (codes[0] ?? '000300.SH');
      const [snapshot, history] = await Promise.all([
        fuyaoGet(ctx, `/api/a-share-index/prices/snapshot?thscodes=${enc(codes.join(','))}`),
        fuyaoGet(ctx, `/api/a-share-index/prices/historical?thscode=${enc(historyCode)}&interval=1d&start=${start}&end=${end}`),
      ]);
      const rows = itemsOf(snapshot);
      const bars = itemsOf(history);
      const names: Record<string, string> = { '000012.SH': '国债指数', '000001.SH': '上证指数', '000300.SH': '沪深 300', '000905.SH': '中证 500', '399001.SZ': '深证成指' };
      const first = rows[0] ?? {};
      const firstPct = Number(first.price_change_ratio_pct);
      return {
        ok: true,
        subtitle: `快照共 ${rows.length} 个指数 · ${historyCode} 近一年 ${bars.length} 根日线`,
        facts: rows.slice(0, 4).map((row) => ({
          label: String(names[String(row.thscode)] ?? row.thscode),
          value: `${fmt(row.last_price)} / ${pct(row.price_change_ratio_pct)}`,
          hint: `成交额 ${money(row.turnover)}`,
        })),
        table: {
          columns: ['代码', '名称', '最新', '涨跌幅', '成交额'],
          rows: rows.map((row) => [String(row.thscode ?? '—'), String(names[String(row.thscode)] ?? '—'), fmt(row.last_price), pct(row.price_change_ratio_pct), money(row.turnover)]),
        },
        notes: [`涨跌幅为接口返回的原始百分比数值；首个指数涨跌为 ${Number.isFinite(firstPct) ? pct(firstPct) : '—'}。`, `历史日线样本为首个可用宽基 ${historyCode} 近一年；指数历史字段未做复权。`],
        raw: { snapshot, history: { ...history, item: bars.slice(-12) } },
      };
    },
  },
  {
    id: 'etf',
    title: '国债 ETF 行情与历史',
    kicker: '511010.SH · 快照 · 成交额 · 换手率',
    tagline: '国债 ETF 的实时快照与近一年日线；把期货、指数和基金流动性串起来看。',
    hint: '以 511010.SH 为例看最新价、涨跌幅、成交额、换手率与 242 根近一年日线。',
    requestLabel: 'fund/market/snapshot + fund/market/historical',
    fields: [
      { key: 'code', label: 'ETF 代码（thscode）', defaultValue: '511010.SH', placeholder: '例如 511010.SH、511090.SH' },
      { key: 'days', label: '回看天数', defaultValue: '365', placeholder: '30–3650', help: 'ETF 历史接口一次取一段区间；示例默认 365 天。' },
    ],
    execute: async (ctx, values) => {
      const code = cleanCode(values.code);
      if (!/^[0-9]{6}\.(SH|SZ)$/.test(code)) throw new Error('请输入规范的 ETF 代码，例如 511010.SH');
      const days = Math.min(3650, Math.max(30, Number(values.days) || 365));
      const end = Date.now();
      const start = end - days * DAY_MS;
      const [snapshot, history] = await Promise.all([
        fuyaoGet(ctx, `/api/fund/market/snapshot?thscode=${enc(code)}`),
        fuyaoGet(ctx, `/api/fund/market/historical?thscode=${enc(code)}&interval=1d&start=${start}&end=${end}`),
      ]);
      const row = itemsOf(snapshot)[0] ?? {};
      const bars = itemsOf(history);
      const lastBar = bars[bars.length - 1] ?? {};
      return {
        ok: true,
        subtitle: `区间 ${dateText(bars[0]?.date_ms)} → ${dateText(lastBar.date_ms)} · ${bars.length} 根日线`,
        facts: [
          { label: '最新价', value: fmt(row.last_price, 3) },
          { label: '涨跌幅', value: pct(row.price_change_ratio_pct) },
          { label: '成交额', value: money(row.turnover) },
          { label: '换手率', value: ratio(row.turnover_ratio_pct, 2) },
          { label: '最新收盘', value: fmt(lastBar.close_price, 3) },
          { label: '日线样本', value: `${bars.length} 根` },
        ],
        table: {
          columns: ['日期', '开盘', '最高', '最低', '收盘', '成交量', '成交额'],
          rows: bars.slice(-5).map((bar) => [dateText(bar.date_ms), fmt(bar.open_price, 3), fmt(bar.high_price, 3), fmt(bar.low_price, 3), fmt(bar.close_price, 3), fmt(bar.volume, 0), money(bar.turnover)]),
        },
        notes: ['该 ETF 历史日线返回 adjust=null，但字段口径实际为前复权；显示与下游计算都按前复权处理。', '成交额 / 换手率是当前快照值，不是全天结算值。'],
        raw: { snapshot, history: { ...history, item: bars.slice(-12) } },
      };
    },
  },
  {
    id: 'fund',
    title: '基金净值与业绩',
    kicker: '净值 · 区间收益 · 最大回撤 · 批量对比',
    tagline: '单位净值、复权净值、区间收益与回撤；债券基金与 ETF 的日常尽调入口。',
    hint: '以 511010.SH 为例：近 3 月 60 个净值点、收益、回撤与基金经理资料。',
    requestLabel: 'fund/performance/nav + returns + drawdowns + profile/detail',
    fields: [{ key: 'code', label: '基金代码（thscode）', defaultValue: '511010.SH', placeholder: '例如 511010.SH、511260.SH', help: '支持场内 ETF 与场外基金代码；场外代码通常以 .OF 结尾。' }],
    execute: async (ctx, values) => {
      const code = cleanCode(values.code);
      if (!/^[0-9A-Z]{6}\.(SH|SZ|OF)$/.test(code)) throw new Error('请输入规范的基金代码，例如 511010.SH');
      const [profile, nav, returns, drawdowns] = await Promise.all([
        fuyaoGet(ctx, `/api/fund/profile/detail?thscode=${enc(code)}`),
        fuyaoGet(ctx, `/api/fund/performance/nav?thscode=${enc(code)}&range=tmonth&nav_type=unit,adj`),
        fuyaoGet(ctx, `/api/fund/performance/returns?thscodes=${enc(code)}`),
        fuyaoGet(ctx, `/api/fund/performance/drawdowns?thscodes=${enc(code)}`),
      ]);
      const fund = itemsOf(profile)[0] ?? {};
      const navRows = itemsOf(nav);
      const lastNav = navRows[navRows.length - 1] ?? {};
      const perf = itemsOf(returns)[0] ?? {};
      const dd = itemsOf(drawdowns)[0] ?? {};
      return {
        ok: true,
        subtitle: `${String(fund.fund_name ?? code)} · 基金经理 ${String(fund.manager_name ?? '—')}`,
        facts: [
          { label: '单位净值', value: fmt(lastNav.unit_nav, 3), hint: dateText(lastNav.nav_date) },
          { label: '复权净值', value: fmt(lastNav.adj_nav, 4) },
          { label: '净值样本', value: `${navRows.length} 点`, hint: 'range=tmonth' },
          { label: '近 3 月收益', value: pct(perf.return_tmonth) },
          { label: '近 1 年收益', value: pct(perf.return_year), hint: perf.rank_year ? `同类排名 ${perf.rank_year}/${perf.rank_total_year}` : undefined },
          { label: '近 1 年回撤', value: ratio(dd.year) },
        ],
        table: {
          columns: ['区间', '收益', '同类排名'],
          rows: [
            ['近 1 月', pct(perf.return_month), perf.rank_month ? `${perf.rank_month}/${perf.rank_total_month ?? '—'}` : '—'],
            ['近 3 月', pct(perf.return_tmonth), perf.rank_tmonth ? `${perf.rank_tmonth}/${perf.rank_total_tmonth ?? '—'}` : '—'],
            ['近 6 月', pct(perf.return_hyear), perf.rank_hyear ? `${perf.rank_hyear}/${perf.rank_total_hyear ?? '—'}` : '—'],
            ['近 1 年', pct(perf.return_year), perf.rank_year ? `${perf.rank_year}/${perf.rank_total_year ?? '—'}` : '—'],
            ['近 3 年', pct(perf.return_tyear), perf.rank_tyear ? `${perf.rank_tyear}/${perf.rank_total_tyear ?? '—'}` : '—'],
            ['成立以来', pct(perf.return_now), perf.rank_now ? `${perf.rank_now}/${perf.rank_total_now ?? '—'}` : '—'],
          ],
        },
        notes: ['基金净值接口的合法 range 为 week/month/tmonth/hyear/year/twoyear/tyear/fyear；quarter 会返回 1003。', '规模、经理与费率等来自基金资料接口；收益、回撤字段按接口原值以百分比显示。'],
        raw: { profile, nav: { ...nav, item: navRows.slice(-8) }, returns, drawdowns },
      };
    },
  },
  {
    id: 'holdings',
    title: '资产配置与债券持仓',
    kicker: '披露口径 · 报告期 · 前十大持仓',
    tagline: '看到基金真实的债券暴露、披露报告期与重仓债券；披露时滞必须明确标注。',
    hint: '以 511010.SH 最新季度披露为例：债券占比 98.16%，看前五大持仓与披露日期。',
    requestLabel: 'portfolio/asset-allocation + bond-report-dates + bond-history',
    fields: [{ key: 'code', label: '基金代码（thscode）', defaultValue: '511010.SH', placeholder: '例如 511010.SH' }],
    execute: async (ctx, values) => {
      const code = cleanCode(values.code);
      if (!/^[0-9A-Z]{6}\.(SH|SZ|OF)$/.test(code)) throw new Error('请输入规范的基金代码，例如 511010.SH');
      const [allocationRaw, datesRaw] = await Promise.all([
        fuyaoGet(ctx, `/api/fund/portfolio/asset-allocation?thscode=${enc(code)}`),
        fuyaoGet(ctx, `/api/fund/portfolio/bond-report-dates?thscode=${enc(code)}`),
      ]);
      const dates = itemsOf(datesRaw);
      const latestDate = dates[0];
      if (!latestDate) throw new Error('该基金没有返回债券持仓报告期');
      const endDate = dateText(latestDate.end_date_ms);
      const period = String(latestDate.report_type ?? latestDate.report_type_name ?? 'quarter');
      if (!/^\d{4}-\d{2}-\d{2}$/.test(endDate)) throw new Error('无法解析最新债券披露报告期');
      const history = await fuyaoGet(ctx, `/api/fund/portfolio/bond-history?thscode=${enc(code)}&report_type=${enc(period)}&end_date=${enc(endDate)}`);
      const allocation = itemsOf(allocationRaw)[0] ?? {};
      const top = itemsOf(history);
      return {
        ok: true,
        subtitle: `最新披露报告期 ${endDate} · ${String(latestDate.report_type_name ?? period)}`,
        facts: [
          { label: '债券资产占比', value: ratio(allocation.bond_ratio_pct) },
          { label: '股票资产占比', value: ratio(allocation.stock_ratio_pct) },
          { label: '披露报告期', value: endDate, hint: '不是实时仓位，存在披露时滞' },
          { label: '前两大债券', value: top.slice(0, 2).map((item) => `${String(item.name ?? '—')} ${fmt(item.hold_ratio)}%`).join(' / ') || '—' },
          { label: '持仓条目', value: `${top.length} 条` },
          { label: '现金及其他', value: ratio(allocation.deposit_ratio_pct) },
        ],
        table: {
          columns: ['排名', '债券名称', '披露代码', '占净值比'],
          rows: top.map((item) => [fmt(item.rank ?? '—', 0), String(item.name ?? '—'), String(item.thscode ?? '—'), ratio(item.hold_ratio)]),
        },
        notes: ['资产配置接口的 report_date_ms 可能为空；报告期取债券持仓历史接口返回的最新披露日期。', '债券历史中的代码为披露原样（如 019834、E01508），不与行情接口的 thscode 强制归一，也不拼接现券行情。', '该数据属于定期报告披露口径，可能滞后于实际持仓。'],
        raw: { allocation: allocationRaw, reportDates: datesRaw, bondHistory: history },
      };
    },
  },
  {
    id: 'credit',
    title: '主体财务与公告',
    kicker: '万科Ａ · 财务指标 · 公告 · 公告类快讯',
    tagline: '从主体关联股票到财务指标、公告列表与公告类快讯，做信用侧事件的快速下钻。',
    hint: '搜索「万科」并自动下钻财务指标、最新公告与公告类快讯；演示万科A→万科的检索回退。',
    requestLabel: 'meta/tickers/search + a-share/financials/indicators + news/notice/list + news/flash/list',
    fields: [
      { key: 'query', label: '主体名称 / 简称', defaultValue: '万科', placeholder: '例如 万科、上海电气', help: '检索支持简称；若输入「万科A」返回空，会自动去掉结尾 A 再试一次。' },
      { key: 'report', label: '财务报告期', defaultValue: '2025-4', placeholder: '2025-4', help: '接口格式为 YYYY-报告期序号，例如 2025-4 表示 2025 年年报。' },
    ],
    execute: async (ctx, values) => {
      const inputName = values.query.trim();
      if (!inputName) throw new Error('请输入要检索的主体名称');
      const report = values.report.trim() || '2025-4';
      const findTicker = async (name: string): Promise<Array<Record<string, unknown>>> => {
        const data = await fuyaoGet(ctx, `/api/meta/tickers/search?q=${enc(name)}&asset_type=a-share&limit=5`);
        return itemsOf(data);
      };
      let candidates = await findTicker(inputName);
      let resolvedQuery = inputName;
      if (candidates.length === 0) {
        const fallback = inputName.replace(/[AaＡａ]\s*$/, '').trim();
        if (fallback && fallback !== inputName) {
          candidates = await findTicker(fallback);
          resolvedQuery = fallback;
        }
      }
      const ticker = candidates[0];
      if (!ticker || typeof ticker.thscode !== 'string') throw new Error('未找到对应的 A 股主体，请换一个简称，例如「万科」');
      const code = ticker.thscode;
      const [financials, noticesRaw, flashRaw] = await Promise.all([
        fuyaoGet(ctx, `/api/a-share/financials/indicators?thscode=${enc(code)}&report=${enc(report)}`),
        fuyaoGet(ctx, `/api/news/notice/list?thscode=${enc(code)}&ctime=0&limit=3&classify=all`),
        fuyaoGet(ctx, `/api/news/flash/list?tag_id=34843&seq=0`),
      ]);
      const abilities = Array.isArray(financials.abilities) ? financials.abilities.map((group) => asObject(group)) : [];
      const indicatorItems = abilities.flatMap((group) => (Array.isArray(group.indicators) ? group.indicators : []));
      const abilityCount = abilities.length || Number(financials.abilityCount ?? 0) || indicatorItems.length || itemsOf(financials).length;
      const indicatorCount = indicatorItems.length || itemsOf(financials).length;
      const notices = itemsOf(noticesRaw);
      const flash = itemsOf(flashRaw);
      return {
        ok: true,
        subtitle: `${String(ticker.name ?? resolvedQuery)} · ${code} · 报告期 ${String(financials.report ?? report)}`,
        facts: [
          { label: '关联标的', value: `${String(ticker.name ?? discoveredName(ticker, resolvedQuery))} ${code}` },
          { label: '报告期', value: String(financials.report ?? report) },
          { label: '财务指标', value: `${abilityCount} 类`, hint: indicatorCount > 0 ? `本次返回 ${indicatorCount} 项指标` : '一次返回成长、盈利、偿债、营运与现金流等指标' },
          { label: '公告条目', value: `${notices.length} 条`, hint: '已展示最新一页' },
          { label: '公告类快讯', value: `${flash.length} 条` },
          { label: '检索用词', value: resolvedQuery, hint: inputName !== resolvedQuery ? `原词「${inputName}」为空，已回退到简称` : '原词直接命中' },
        ],
        table: {
          columns: ['日期', '公告标题', 'seq'],
          rows: notices.map((notice) => [String(notice.date ?? '—'), String(notice.title ?? '—'), String(notice.seq ?? '—')]),
        },
        notes: ['公告列表的 next 游标可能是科学计数法字符串（如 1.796…E9）；插件保持字符串原样，不转为 number。', '公告详情 summary 可能为空，原始 JSON 中保留 pc_url 原文入口。', '财务指标数值、公告标题与快讯均保持上游原样，不做二次解读。'],
        raw: { search: { resolvedQuery, candidates }, financials, notices: noticesRaw, flash: flashRaw },
      };
    },
  },
];

function discoveredName(ticker: Record<string, unknown>, fallback: string): string {
  return typeof ticker.name === 'string' && ticker.name ? ticker.name : fallback;
}

/* ────────────────────────────── iFinD HTTP 功能实例 ────────────────────────────── */

const IFIND_PRESETS: [IFindPreset, ...IFindPreset[]] = [
  {
    id: 'bond-history',
    title: '债券历史行情与估值',
    kicker: 'cmd_history_quotation · 收益率 · 久期 · 凸性',
    tagline: '交易所债券的日行情与债券专用字段；对固收研究而言，是比 Fuyao 更贴近定价分析的一层。',
    hint: '以 019834.SH 为例，取 30 天日线并同时看收盘价、到期收益率、修正久期与凸性。',
    endpoint: 'cmd_history_quotation',
    gateway: 'ft',
    fields: [
      { key: 'code', label: '债券代码', defaultValue: '019834.SH', placeholder: '例如 019834.SH', help: '示例代码来自本次基金持仓披露；银行间现券是否可用取决于账号权限与接口支持。' },
      { key: 'indicators', label: '指标（逗号分隔）', defaultValue: 'close,open,high,low,yieldMaturity,remainingTerm,modifiedDuration,convexity', wide: true },
      { key: 'startDate', label: '开始日期', defaultValue: () => isoDate(-30) },
      { key: 'endDate', label: '结束日期', defaultValue: () => isoDate(0) },
    ],
    build: (values) => ({
      codes: cleanCode(values.code),
      indicators: values.indicators.trim(),
      startdate: values.startDate.trim(),
      enddate: values.endDate.trim(),
      functionpara: { Interval: 'D', CPS: '1', PriceType: '1' },
    }),
    notes: ['收益率、剩余期限、久期、凸性为债券历史行情专用字段；PriceType=1 为全价，2 为净价。', '交易所债券可通过行情接口取到；银行间债券在部分接口/账号上不受支持，遇到 errorcode 请按错误码处理。', 'CMS / 估值口径与成交口径不同；不要把接口值误当成中债估值。'],
  },
  {
    id: 'edb',
    title: '宏观与利率 EDB',
    kicker: 'edb_service · 利率走势 · 宏观时间序列',
    tagline: '把宏观、利率走势与行业指标接进工作台；示例使用官方手册的 EDB 指标 ID。',
    hint: '用官方手册中的两个 EDB 指标，取近一年宏观时间序列，返回表与末值会直接展示。',
    endpoint: 'edb_service',
    gateway: 'quant',
    fields: [
      { key: 'indicators', label: 'EDB 指标 ID（逗号分隔）', defaultValue: 'M001620326,M002822183', wide: true, help: '指标 ID 可在 iFinD 超级命令或客户端检索后复制；本示例来自官方 HTTP API 手册。' },
      { key: 'startDate', label: '开始日期', defaultValue: () => isoDate(-365) },
      { key: 'endDate', label: '结束日期', defaultValue: () => isoDate(0) },
    ],
    build: (values) => ({ indicators: values.indicators.trim(), startdate: values.startDate.trim(), enddate: values.endDate.trim() }),
    notes: ['EDB 为宏观与行业指标序列，更新频率取决于每个指标本身。', '指标 ID 与频率由官方超级命令生成；插件只负责把请求送到白名单接口并展示末值与表。'],
  },
  {
    id: 'basic',
    title: '基础指标与财务字段',
    kicker: 'basic_data_service · ROE 等指标',
    tagline: '财务、估值与主体基础指标；指标名和参数由超级命令检索生成，这里给出一个可直接运行的 ROE 结构。',
    hint: '以 300033.SZ 的 2024 年报 ROE 为例，演示 indipara 指标与参数结构。',
    endpoint: 'basic_data_service',
    gateway: 'quant',
    fields: [
      { key: 'code', label: '证券代码', defaultValue: '300033.SZ', placeholder: '例如 300033.SZ' },
      { key: 'indicator', label: '指标英文名', defaultValue: 'ths_roe_stock', help: '指标名大小写敏感；在超级命令里选中指标后可复制对应英文名。' },
      { key: 'indicatorParam', label: '指标参数', defaultValue: '20241231', help: '不同指标的参数不同；财务指标通常需要报告期 YYYYMMDD。' },
    ],
    build: (values) => ({
      codes: cleanCode(values.code),
      indipara: [{ indicator: values.indicator.trim(), indiparams: [values.indicatorParam.trim()] }],
    }),
    notes: ['示例为官方手册的 ROE 指标；修改指标名后需自行确认参数个数与含义。', '基础指标权限与指标覆盖以账号套餐为准；空表不一定是无数据，先看 errorcode。'],
  },
  {
    id: 'datapool',
    title: '专题报表 · REITs 一览',
    kicker: 'data_pool · 2000+ 报表',
    tagline: '专题报表适合取债券 / 基金 / 期货 / 期权 / 宏观等标准化报表；示例是官方手册的 REITs 项目一览。',
    hint: '用报表 p03341 取 REITs 项目一览，观察 reportname、functionpara 与 outputpara 的结构。',
    endpoint: 'data_pool',
    gateway: 'quant',
    fields: [
      { key: 'reportname', label: '报表编码', defaultValue: 'p03341', placeholder: '例如 p03341' },
      { key: 'sdate', label: '开始日期', defaultValue: '20210421' },
      { key: 'edate', label: '结束日期', defaultValue: '20211119' },
      { key: 'outputpara', label: '输出字段', defaultValue: 'p03341_f001:Y,p03341_f002:Y', wide: true, help: '字段编码可通过超级命令的报表工具查看并生成。' },
    ],
    build: (values) => ({
      reportname: values.reportname.trim(),
      functionpara: { sdate: values.sdate.trim(), edate: values.edate.trim(), xmzt: '全部', jcsslx: '全部', jys: '全部' },
      outputpara: values.outputpara.trim(),
    }),
    notes: ['报表编码、筛选条件与输出字段以超级命令为准；当前示例来自官方手册。', '专题报表的字段数很多，建议在插件里只选分析所需列，避免一次拉取过多。'],
  },
  {
    id: 'realtime',
    title: '实时行情快照',
    kicker: 'real_time_quotation · 多证券',
    tagline: '一次取多只证券的最新行情快照；适合固收研究里跟踪转债正股、ETF 与相关权益。',
    hint: '以 300033.SZ 和 511010.SH 为例，取最新、开盘、最高、最低的快照。',
    endpoint: 'real_time_quotation',
    gateway: 'quant',
    fields: [
      { key: 'codes', label: '证券代码（逗号分隔）', defaultValue: '300033.SZ,511010.SH', wide: true },
      { key: 'indicators', label: '指标（逗号分隔）', defaultValue: 'open,high,low,latest', wide: true },
    ],
    build: (values) => ({ codes: values.codes.split(/[,，\s]+/).map(cleanCode).filter(Boolean).join(','), indicators: values.indicators.trim() }),
    notes: ['实时行情覆盖范围取决于账号权限与市场；美股实时权限另有单独错误码。', '快照不是逐笔；不要把快照价格当作可成交报价。'],
  },
  {
    id: 'fundval',
    title: '基金实时估值',
    kicker: 'fund_valuation · 盘中估算',
    tagline: '基金实时估值、估值涨跌幅与 30 日平均偏差；适合盘中观察债券 ETF / 债基。',
    hint: '用 000001.OF 与 000003.OF 的最新估值，查看 realTimeValuation 与 30 日偏差字段。',
    endpoint: 'fund_valuation',
    gateway: 'quant',
    fields: [
      { key: 'codes', label: '基金代码（逗号分隔）', defaultValue: '000001.OF,000003.OF', wide: true },
      { key: 'onlyLastest', label: '仅最新一条', defaultValue: '1', help: '1 = 只返回最新估值；0 = 返回区间，需要同时填写 beginTime / endTime。' },
      { key: 'outputpara', label: '输出字段', defaultValue: 'realTimeValuation:Y,changeRatioValuation:Y,Deviation30TDays:Y', wide: true },
    ],
    build: (values) => ({
      codes: values.codes.split(/[,，\s]+/).map(cleanCode).filter(Boolean).join(','),
      functionpara: { onlyLastest: values.onlyLastest.trim() || '1' },
      outputpara: values.outputpara.trim(),
    }),
    notes: ['基金实时估值为估算值，不等于基金公司公布的正式净值；30 日偏差是重要校验项。', '若将 onlyLastest 设为 0，需在 functionpara 中补 beginTime / endTime。'],
  },
];

function buildIFindOutcome(preset: IFindPreset, payload: JsonObject, bodyRaw: JsonValue, elapsedMs: number): RunResult {
  const body = asObject(bodyRaw);
  const tables = Array.isArray(body.tables) ? body.tables.filter((item): item is Record<string, unknown> => Boolean(item) && typeof item === 'object') : [];
  const facts: Fact[] = [
    { label: 'errorcode', value: String(body.errorcode ?? '—') },
    { label: 'dataVol', value: fmt(body.dataVol, 0) },
    { label: 'tables', value: `${tables.length}` },
    { label: 'perf', value: body.perf !== undefined ? `${fmt(body.perf, 0)} ms` : '—' },
  ];
  const rows: string[][] = [];
  const pushFact = (fact: Fact) => {
    if (facts.length < 8) facts.push(fact);
  };
  tables.slice(0, 4).forEach((tableEntry, tableIndex) => {
    const nested = tableEntry.table && typeof tableEntry.table === 'object' && !Array.isArray(tableEntry.table);
    const series = asObject(nested ? tableEntry.table : tableEntry);
    const group = String(tableEntry.thscode ?? tableEntry.indicator ?? tableEntry.id ?? tableEntry.reportname ?? `表 ${tableIndex + 1}`);
    for (const [key, value] of Object.entries(series)) {
      if (Array.isArray(value)) {
        const last = value[value.length - 1];
        const lastText = last !== null && typeof last === 'object' ? JSON.stringify(last) : fmt(last, 4);
        rows.push([group, key, lastText, `${value.length}`]);
        if (value.length > 0) pushFact({ label: key, value: lastText, hint: `${group} · ${value.length} 个点` });
      } else if (nested && (typeof value === 'number' || typeof value === 'string')) {
        rows.push([group, key, String(value), '1']);
        pushFact({ label: key, value: String(value), hint: group });
      }
    }
  });
  return {
    ok: true,
    title: preset.title,
    subtitle: `${preset.endpoint} · ${preset.gateway === 'ft' ? 'ft.10jqka.com.cn' : 'quantapi.51ifind.com'} · HTTP API`,
    facts,
    table: rows.length > 0 ? { columns: ['分组', '字段', '末值', '点数'], rows } : undefined,
    notes: [...preset.notes, '字段名、数值与日期均保持 iFinD 返回原样；插件仅做展示与末值抽取。'],
    raw: { request: payload, response: bodyRaw },
    elapsedMs,
  };
}

/* ────────────────────────────── 界面小组件 ────────────────────────────── */

function StatusBadge({ ready, label }: { ready: boolean; label?: string }) {
  return (
    <Badge tone={ready ? 'success' : 'warning'} dot>
      {label ?? (ready ? '已配置' : '未配置')}
    </Badge>
  );
}

function ResultPanel({ result, running, idleTitle, idleHint }: { result: RunResult | null; running: boolean; idleTitle: string; idleHint: string }) {
  if (running) {
    return (
      <div className="ths-result ths-result--loading" data-testid="ths-result-loading">
        <Icon name="loader-circle" size={20} className="wb-spin" />
        <div>
          <strong>正在请求上游数据…</strong>
          <span>结果会保留原始 JSON 与耗时，便于核验口径。</span>
        </div>
      </div>
    );
  }
  if (!result) {
    return (
      <div className="ths-result-empty">
        <EmptyState compact icon={<Icon name="sparkles" size={20} />} title={idleTitle} description={idleHint} />
      </div>
    );
  }
  const raw = result.raw === undefined ? '' : rawText(result.raw);
  return (
    <div className={`ths-result ${result.ok ? 'is-ok' : 'is-error'}`} data-testid="ths-result">
      <div className="ths-result__head">
        <div>
          <div className="ths-result__meta">{result.ok ? 'RUN OK' : 'RUN ERROR'}{result.elapsedMs !== undefined ? ` · ${Math.round(result.elapsedMs)} ms` : ''}</div>
          <h3>{result.title}</h3>
          {result.subtitle ? <p>{result.subtitle}</p> : null}
        </div>
        <Badge tone={result.ok ? 'success' : 'danger'} dot>{result.ok ? '成功' : '失败'}</Badge>
      </div>
      {result.error ? (
        <Callout tone="danger" title="本次取数未完成" className="ths-result__error">
          {result.error}
        </Callout>
      ) : null}
      {result.facts.length > 0 ? (
        <div className="ths-facts">
          {result.facts.map((fact) => (
            <div className="ths-fact" key={`${fact.label}-${fact.value}`}>
              <span>{fact.label}</span>
              <strong>{fact.value}</strong>
              {fact.hint ? <small>{fact.hint}</small> : null}
            </div>
          ))}
        </div>
      ) : null}
      {result.table && result.table.rows.length > 0 ? (
        <div className="ths-table-wrap">
          <table className="ths-table">
            <thead>
              <tr>{result.table.columns.map((column) => <th key={column}>{column}</th>)}</tr>
            </thead>
            <tbody>
              {result.table.rows.map((row, index) => (
                <tr key={`${row[0] ?? index}-${index}`}>
                  {row.map((cell, cellIndex) => <td key={cellIndex}>{cell}</td>)}
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      ) : null}
      {result.notes && result.notes.length > 0 ? (
        <ul className="ths-notes">
          {result.notes.map((note) => <li key={note}>{note}</li>)}
        </ul>
      ) : null}
      {raw ? (
        <details className="ths-raw">
          <summary>原始 JSON（展示已截断）</summary>
          <pre>{raw}</pre>
        </details>
      ) : null}
    </div>
  );
}

function HistoryCard({ items, title, actions }: { items: HistoryItem[]; title: string; actions?: ReactNode }) {
  return (
    <Card className="ths-history" padding="md">
      <div className="ths-section-head">
        <div>
          <div className="ths-eyebrow">演练记录</div>
          <h3>{title}</h3>
        </div>
        {actions}
      </div>
      {items.length === 0 ? (
        <div className="ths-history__empty">还没有成功取数记录；运行实例后会写入本机 <code>records/</code>，用于收盘简报。</div>
      ) : (
        <div className="ths-history__list">
          {items.slice(0, 6).map((item) => (
            <div className="ths-history__item" key={item.id}>
              <div className="ths-history__item-main">
                <div className="ths-history__item-title"><span>{item.title}</span><Badge tone="success">成功</Badge></div>
                <div className="ths-history__item-facts">
                  {item.facts.slice(0, 3).map((fact) => <span key={fact.label}>{fact.label} <b>{fact.value}</b></span>)}
                </div>
              </div>
              <div className="ths-history__item-time"><span>{clockText(item.createdAt)}</span><small>{item.durationMs} ms</small></div>
            </div>
          ))}
        </div>
      )}
    </Card>
  );
}

/* ────────────────────────────── 凭据卡片 ────────────────────────────── */

function FuyaoCredentialCard({
  ctx,
  statuses,
  onStatuses,
  onReadyChange,
}: {
  ctx: PluginContext;
  statuses: NetworkSecretStatus[] | null;
  onStatuses: (next: NetworkSecretStatus[]) => void;
  onReadyChange?: (ready: boolean) => void;
}) {
  const [value, setValue] = useState('');
  const [saving, setSaving] = useState(false);
  const [clearing, setClearing] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const status = parseStatus(statuses, 'fuyao');
  const ready = Boolean(status?.configured);

  useEffect(() => {
    onReadyChange?.(ready);
  }, [ready, onReadyChange]);

  const save = async () => {
    setError(null);
    if (value.trim().length < 8) {
      setError('请输入有效的同花顺 API Key');
      return;
    }
    setSaving(true);
    try {
      const next = await ctx.network.setSecret('fuyao', 'apiKey', value.trim());
      onStatuses(next);
      setValue('');
      ctx.notifications.toast({ title: 'API Key 已保存到本机密钥', description: '明文只由内核保管，页面不再读取。', tone: 'success' });
    } catch (err) {
      setError(errorText(err));
    } finally {
      setSaving(false);
    }
  };

  const clear = async () => {
    if (typeof window !== 'undefined' && !window.confirm('清除已保存的 Fuyao API Key？')) return;
    setError(null);
    setClearing(true);
    try {
      const next = await ctx.network.clearSecret('fuyao');
      onStatuses(next);
      setValue('');
      ctx.notifications.toast({ title: '已清除 Fuyao API Key', tone: 'neutral' });
    } catch (err) {
      setError(errorText(err));
    } finally {
      setClearing(false);
    }
  };

  return (
    <Card className="ths-card ths-cred" padding="md">
      <div className="ths-section-head">
        <div>
          <div className="ths-eyebrow">连接凭据 · Fuyao REST</div>
          <h3>同花顺 API Key</h3>
        </div>
        <StatusBadge ready={ready} />
      </div>
      <div className="ths-cred__hint">
        <span>{ready ? '已从本机密钥加载；密钥不会回传到页面。' : '保存后即可在右侧运行实例；密钥由内核注入请求头。'}</span>
        <HelpTip
          label="API Key 说明"
          content={
            <>
              <strong>凭据位置：</strong>默认在 <code>~/.workbench/secrets/fuyao.key</code>（旧名 <code>tonghuashun.key</code> 会自动识别）。
              <br />
              页面与日志不读取明文；<code>X-api-key</code> 只由 Workbench Rust 内核注入。
            </>
          }
        />
      </div>
      <Field label="同花顺 API Key" htmlFor="ths-fuyao-key">
        <Input
          id="ths-fuyao-key"
          type="password"
          autoComplete="off"
          spellCheck={false}
          value={value}
          onChange={(event) => setValue(event.target.value)}
          placeholder={ready ? '输入新 Key 可替换当前值' : '粘贴同花顺金融数据 API Key'}
        />
      </Field>
      {error ? <p className="ths-form-error" role="alert">{error}</p> : null}
      <div className="ths-card-actions">
        <Button variant="primary" size="sm" loading={saving} onClick={() => void save()}>保存到本机密钥</Button>
        {ready ? <Button variant="ghost" size="sm" loading={clearing} onClick={() => void clear()}>清除</Button> : null}
      </div>
    </Card>
  );
}

function IFindCredentialCard({
  ctx,
  statuses,
  onStatuses,
}: {
  ctx: PluginContext;
  statuses: NetworkSecretStatus[] | null;
  onStatuses: (next: NetworkSecretStatus[]) => void;
}) {
  const status = parseStatus(statuses, 'ifind');
  const refreshReady = Boolean(status?.fields.refreshToken);
  const accessReady = Boolean(status?.fields.accessToken);
  const ready = Boolean(status?.configured);
  const [kind, setKind] = useState<'refreshToken' | 'accessToken'>('refreshToken');
  const [value, setValue] = useState('');
  const [saving, setSaving] = useState(false);
  const [clearing, setClearing] = useState(false);
  const [error, setError] = useState<string | null>(null);

  useEffect(() => {
    if (!refreshReady && accessReady) setKind('accessToken');
  }, [refreshReady, accessReady]);

  const save = async () => {
    setError(null);
    if (value.trim().length < 8) {
      setError(kind === 'refreshToken' ? '请输入有效的 refresh_token' : '请输入有效的 access_token');
      return;
    }
    setSaving(true);
    try {
      const next = await ctx.network.setSecret('ifind', kind, value.trim());
      onStatuses(next);
      setValue('');
      ctx.notifications.toast({ title: 'iFinD Token 已保存到本机密钥', description: kind === 'refreshToken' ? '内核会用它换取并缓存 access_token。' : 'access_token 过期后需保存新的令牌。', tone: 'success' });
    } catch (err) {
      setError(errorText(err));
    } finally {
      setSaving(false);
    }
  };

  const clear = async () => {
    if (typeof window !== 'undefined' && !window.confirm('清除已保存的 iFinD refresh_token 与 access_token？')) return;
    setError(null);
    setClearing(true);
    try {
      const next = await ctx.network.clearSecret('ifind');
      onStatuses(next);
      setValue('');
      ctx.notifications.toast({ title: '已清除 iFinD Token', tone: 'neutral' });
    } catch (err) {
      setError(errorText(err));
    } finally {
      setClearing(false);
    }
  };

  return (
    <Card className="ths-card ths-cred" padding="md">
      <div className="ths-section-head">
        <div>
          <div className="ths-eyebrow">连接凭据 · iFinD HTTP</div>
          <h3>超级命令 Token</h3>
        </div>
        <StatusBadge ready={ready} />
      </div>
      <div className="ths-cred__hint">
        <span>
          {ready
            ? refreshReady
              ? '已保存 refresh_token；access_token 由内核自动换取并最多缓存 7 天。'
              : '当前仅有 access_token（约 7 天有效）；失效前请更新，或改存 refresh_token。'
            : '保存 refresh_token 或 access_token 后，右侧实例才能请求 iFinD HTTP API。'}
        </span>
        <HelpTip
          label="Token 说明"
          content={
            <>
              <strong>refresh_token：</strong>长效凭证，只在内核用于换取 access_token；更换后所有环境旧令牌失效。
              <br />
              <strong>access_token：</strong>直接取数的短期凭证，约 7 天有效；首次生成后最多绑定 20 个 IP。
              <br />
              凭据默认保存在 <code>~/.workbench/secrets/</code>，由内核读取，页面不回显。
            </>
          }
        />
      </div>
      <div className="ths-token-flags">
        <span className={refreshReady ? 'is-ready' : ''}><Icon name={refreshReady ? 'check' : 'minus'} size={11} /> refresh_token</span>
        <span className={accessReady ? 'is-ready' : ''}><Icon name={accessReady ? 'check' : 'minus'} size={11} /> access_token</span>
      </div>
      <Field label="保存类型" htmlFor="ths-token-kind">
        <Select id="ths-token-kind" value={kind} onChange={(event) => setKind(event.target.value as 'refreshToken' | 'accessToken')}>
          <option value="refreshToken">refresh_token（推荐，长效）</option>
          <option value="accessToken">access_token（短期，约 7 天）</option>
        </Select>
      </Field>
      <Field label={kind === 'refreshToken' ? 'refresh_token' : 'access_token'} htmlFor="ths-ifind-token">
        <Input
          id="ths-ifind-token"
          type="password"
          autoComplete="off"
          spellCheck={false}
          value={value}
          onChange={(event) => setValue(event.target.value)}
          placeholder={kind === 'refreshToken' ? '粘贴超级命令 refresh_token' : '粘贴 access_token'}
        />
      </Field>
      {error ? <p className="ths-form-error" role="alert">{error}</p> : null}
      <div className="ths-card-actions">
        <Button variant="primary" size="sm" loading={saving} onClick={() => void save()}>保存到本机密钥</Button>
        {ready ? <Button variant="ghost" size="sm" loading={clearing} onClick={() => void clear()}>清除</Button> : null}
      </div>
    </Card>
  );
}

/* ────────────────────────────── API Key 功能页 ────────────────────────────── */

function FuyaoWorkspace({ ctx }: { ctx: PluginContext }) {
  const [statuses, setStatuses] = useState<NetworkSecretStatus[] | null>(null);
  const [selectedId, setSelectedId] = useState(FUYAO_PRESETS[0].id);
  const [values, setValues] = useState<FieldValues>(() => fieldDefaults(FUYAO_PRESETS[0].fields));
  const [result, setResult] = useState<RunResult | null>(null);
  const [running, setRunning] = useState(false);
  const [history, setHistory] = useState<HistoryItem[]>([]);
  const [exporting, setExporting] = useState(false);
  const runRef = useRef<(preset: FuyaoPreset, nextValues: FieldValues) => Promise<void>>(async () => undefined);

  const selected = useMemo(() => FUYAO_PRESETS.find((preset) => preset.id === selectedId) ?? FUYAO_PRESETS[0], [selectedId]);

  const reloadHistory = useCallback(async () => {
    setHistory(await loadHistory(ctx, 'fuyao'));
  }, [ctx]);

  useEffect(() => {
    let active = true;
    void ctx.network
      .secretStatus()
      .then((next) => {
        if (!active) return;
        setStatuses(next);
      })
      .catch((error) => {
        if (active) ctx.logger.warn('ths.status', `读取凭据状态失败：${errorText(error)}`);
      });
    void reloadHistory();
    return () => {
      active = false;
    };
  }, [ctx, reloadHistory]);

  const selectPreset = (preset: FuyaoPreset, fill = true) => {
    if (running) return;
    setSelectedId(preset.id);
    if (fill) setValues(fieldDefaults(preset.fields));
    setResult(null);
  };

  const runPreset = async (preset: FuyaoPreset, nextValues: FieldValues) => {
    setSelectedId(preset.id);
    setValues(nextValues);
    setRunning(true);
    setResult(null);
    const started = performance.now();
    let outcome: RunResult;
    try {
      let current = statuses;
      if (!current) {
        current = await ctx.network.secretStatus();
        setStatuses(current);
      }
      if (!parseStatus(current, 'fuyao')?.configured) {
        const elapsed = performance.now() - started;
        setResult({
          ok: false,
          title: preset.title,
          subtitle: preset.requestLabel,
          facts: [],
          error: '尚未配置 Fuyao API Key。请在左侧粘贴同花顺 API Key 并保存；保存后点击「运行实例」或右上角「随机实例」。',
          elapsedMs: elapsed,
        });
        return;
      }
      const data = await preset.execute(ctx, nextValues);
      outcome = { ...data, title: preset.title, elapsedMs: performance.now() - started };
      setResult(outcome);
      await saveHistory(ctx, outcome, 'fuyao', preset.id, outcome.elapsedMs ?? 0);
      await reloadHistory();
      ctx.logger.info('ths.fuyao.run', `Fuyao 实例成功：${preset.title}`, { presetId: preset.id, ms: Math.round(outcome.elapsedMs ?? 0) });
    } catch (error) {
      const elapsed = performance.now() - started;
      outcome = {
        ok: false,
        title: preset.title,
        subtitle: preset.requestLabel,
        facts: [],
        error: errorText(error),
        elapsedMs: elapsed,
      };
      setResult(outcome);
      ctx.logger.warn('ths.fuyao.run', `Fuyao 实例失败：${preset.title}`, { presetId: preset.id, error: errorText(error) });
    } finally {
      setRunning(false);
    }
  };
  runRef.current = runPreset;

  useEffect(() => {
    const examples = FUYAO_PRESETS.map((preset) => ({
      id: preset.id,
      title: preset.title,
      hint: preset.hint,
      apply: () => runRef.current(preset, fieldDefaults(preset.fields)),
    }));
    return ctx.examples.register('console', examples);
  }, [ctx]);

  const updateField = (key: string, nextValue: string) => {
    const next = { ...values, [key]: nextValue };
    setValues(next);
  };

  const exportBrief = async () => {
    setExporting(true);
    try {
      const all = await loadHistory(ctx, 'fuyao');
      const successful = all.filter((item) => item.ok).slice(0, 7);
      if (successful.length === 0) {
        ctx.notifications.toast({ title: '暂无成功演练可供简报', description: '先运行至少一个 Fuyao 实例。', tone: 'warning' });
        return;
      }
      const lines: string[] = [
        '# 固收收盘简报',
        '',
        `- 生成时间：${new Date().toLocaleString('zh-CN', { hour12: false })}`,
        '- 数据来源：同花顺金融数据 API（Fuyao REST）',
        '- 生成工具：Workbench · 同花顺数据插件',
        '- 数据口径：取数结果摘要来自本机演练记录；时点、复权口径与披露口径以原始接口为准',
        '',
        '## 今日演练摘要',
        '',
      ];
      successful.forEach((item, index) => {
        lines.push(`### ${index + 1}. ${item.title}`);
        lines.push('');
        if (item.facts.length === 0) lines.push('- 该实例未记录关键字段。');
        item.facts.forEach((fact) => {
          lines.push(`- ${fact.label}：${fact.value}${fact.hint ? `（${fact.hint}）` : ''}`);
        });
        lines.push('');
      });
      lines.push('---');
      lines.push('');
      lines.push('> 说明：本简报由本地演练记录汇总，仅用于研究复盘，不构成投资建议；ETF 日线按前复权口径，基金资产配置与持仓属于定期披露口径，存在时滞。');
      const saved = await ctx.export.save({
        filename: `固收收盘简报-${compactDate()}.md`,
        format: 'md',
        content: `${lines.join('\n')}\n`,
      });
      ctx.notifications.toast({ title: '收盘简报已导出', description: `${saved.filename} · ${saved.bytes} bytes`, tone: 'success' });
      ctx.logger.info('ths.brief.export', 'Fuyao 收盘简报已导出', { filename: saved.filename, bytes: saved.bytes });
    } catch (error) {
      ctx.notifications.toast({ title: '导出收盘简报失败', description: errorText(error), tone: 'danger' });
    } finally {
      setExporting(false);
    }
  };

  return (
    <div className="ths-layout">
        <aside className="ths-side">
          <FuyaoCredentialCard ctx={ctx} statuses={statuses} onStatuses={setStatuses} />
          <Card className="ths-card ths-funcs" padding="md">
            <div className="ths-section-head">
              <div>
                <div className="ths-eyebrow">一期功能 · 7 项</div>
                <h3>演练实例</h3>
              </div>
              <Badge tone="neutral">6 取数 + 1 简报</Badge>
            </div>
            <div className="ths-func-list">
              {FUYAO_PRESETS.map((preset, index) => (
                <button
                  key={preset.id}
                  type="button"
                  className={`ths-func ${preset.id === selectedId ? 'is-active' : ''}`}
                  onClick={() => selectPreset(preset)}
                  disabled={running}
                  aria-pressed={preset.id === selectedId}
                  data-testid={`ths-fuyao-preset-${preset.id}`}
                >
                  <span className="ths-func__index">{String(index + 1).padStart(2, '0')}</span>
                  <span className="ths-func__text"><strong>{preset.title}</strong><small>{preset.kicker}</small></span>
                  <Icon name="chevron-right" size={14} />
                </button>
              ))}
              <button
                type="button"
                className="ths-func ths-func--brief"
                onClick={() => void exportBrief()}
                disabled={running || exporting || !history.some((item) => item.ok)}
                data-testid="ths-brief-export"
                title={history.some((item) => item.ok) ? '把最近演练汇总为 Markdown 收盘简报' : '先运行任意一个实例，再导出收盘简报'}
              >
                <span className="ths-func__index">07</span>
                <span className="ths-func__text"><strong>日终简报导出</strong><small>本机演练记录 → Markdown</small></span>
                <Icon name="download" size={14} />
              </button>
            </div>
          </Card>
        </aside>

        <section className="ths-main">
          <Card className="ths-console" padding="none">
            <div className="ths-console__head">
              <div>
                <div className="ths-eyebrow">Function console · Fuyao REST</div>
                <h2>{selected.title}</h2>
                <p>{selected.tagline}</p>
              </div>
              <HelpTip
                label="参数与随机实例说明"
                content={
                  <>
                    修改参数后点击「运行实例」即可。右上角的<strong>「随机实例」</strong>会随机抽取一个功能、填入对应参数并实际执行一次，便于快速了解返回结构。
                    <br />
                    每个数字都保留原始 JSON；ETF 日线按前复权标注，披露持仓会标明报告期与时滞。
                  </>
                }
              />
            </div>
            <form
              className="ths-form"
              onSubmit={(event) => {
                event.preventDefault();
                if (!running) void runPreset(selected, values);
              }}
            >
              <div className="ths-form__fields">
                {selected.fields.map((field) => (
                  <Field key={field.key} label={field.label} help={field.help} htmlFor={`${selected.id}-${field.key}`} className={field.wide ? 'ths-field--wide' : undefined}>
                    <Input
                      id={`${selected.id}-${field.key}`}
                      value={values[field.key] ?? ''}
                      placeholder={field.placeholder}
                      spellCheck={false}
                      onChange={(event) => updateField(field.key, event.target.value)}
                    />
                  </Field>
                ))}
              </div>
              <div className="ths-form__footer">
                <code className="ths-request-tag">GET {selected.requestLabel}</code>
                <div className="ths-form__actions">
                  <Button variant="secondary" size="md" onClick={() => selectPreset(selected, true)} disabled={running}>重置参数</Button>
                  <Button variant="primary" size="md" type="submit" loading={running} data-testid="ths-fuyao-run">运行实例</Button>
                </div>
              </div>
            </form>
            <div className="ths-result-wrap">
              <ResultPanel
                result={result}
                running={running}
                idleTitle="选一个固收实例开始"
                idleHint="点左侧功能，或直接点右上角「随机实例」；运行后会同时写入本机演练记录。"
              />
            </div>
          </Card>
          <HistoryCard
            title="最近 Fuyao 演练"
            items={history}
            actions={
              <Button
                variant="secondary"
                size="sm"
                loading={exporting}
                leadingIcon={<Icon name="download" size={14} />}
                onClick={() => void exportBrief()}
                disabled={running || exporting || !history.some((item) => item.ok)}
              >
                导出收盘简报
              </Button>
            }
          />
        </section>
    </div>
  );
}

/* ────────────────────────────── Token 功能页 ────────────────────────────── */

function IFindWorkspace({ ctx }: { ctx: PluginContext }) {
  const [statuses, setStatuses] = useState<NetworkSecretStatus[] | null>(null);
  const [selectedId, setSelectedId] = useState(IFIND_PRESETS[0].id);
  const [values, setValues] = useState<FieldValues>(() => fieldDefaults(IFIND_PRESETS[0].fields));
  const [payloadText, setPayloadText] = useState(() => JSON.stringify(IFIND_PRESETS[0].build(fieldDefaults(IFIND_PRESETS[0].fields)), null, 2));
  const [result, setResult] = useState<RunResult | null>(null);
  const [running, setRunning] = useState(false);
  const [history, setHistory] = useState<HistoryItem[]>([]);
  const [jsonError, setJsonError] = useState<string | null>(null);
  const runRef = useRef<(preset: IFindPreset, fields: FieldValues) => Promise<void>>(async () => undefined);

  const selected = useMemo(() => IFIND_PRESETS.find((preset) => preset.id === selectedId) ?? IFIND_PRESETS[0], [selectedId]);

  const reloadHistory = useCallback(async () => {
    setHistory(await loadHistory(ctx, 'ifind'));
  }, [ctx]);

  useEffect(() => {
    let active = true;
    void ctx.network
      .secretStatus()
      .then((next) => {
        if (!active) return;
        setStatuses(next);
      })
      .catch((error) => {
        if (active) ctx.logger.warn('ths.status', `读取凭据状态失败：${errorText(error)}`);
      });
    void reloadHistory();
    return () => {
      active = false;
    };
  }, [ctx, reloadHistory]);

  const selectPreset = (preset: IFindPreset) => {
    if (running) return;
    const next = fieldDefaults(preset.fields);
    setSelectedId(preset.id);
    setValues(next);
    setPayloadText(JSON.stringify(preset.build(next), null, 2));
    setJsonError(null);
    setResult(null);
  };

  const runPreset = async (preset: IFindPreset, nextFields: FieldValues) => {
    setSelectedId(preset.id);
    setValues(nextFields);
    const canonicalPayload = preset.build(nextFields);
    setPayloadText(JSON.stringify(canonicalPayload, null, 2));
    setJsonError(null);
    setResult(null);
    setRunning(true);
    const started = performance.now();
    try {
      let current = statuses;
      if (!current) {
        current = await ctx.network.secretStatus();
        setStatuses(current);
      }
      if (!parseStatus(current, 'ifind')?.configured) {
        setResult({
          ok: false,
          title: preset.title,
          subtitle: `${preset.endpoint} · ${preset.gateway === 'ft' ? 'ft.10jqka.com.cn' : 'quantapi.51ifind.com'}`,
          facts: [],
          error: '尚未配置 iFinD Token。请在左侧保存 refresh_token 或 access_token；保存后再点击「运行实例」或右上角「随机实例」。',
          raw: { request: canonicalPayload },
          elapsedMs: performance.now() - started,
        });
        return;
      }
      const response = await ctx.network.request({ provider: 'ifind', endpoint: preset.endpoint, payload: canonicalPayload });
      const body = asObject(response.body);
      const errorcode = typeof body.errorcode === 'number' ? body.errorcode : null;
      if (!response.ok || (errorcode !== null && errorcode !== 0)) {
        const elapsed = performance.now() - started;
        setResult({
          ok: false,
          title: preset.title,
          subtitle: `${preset.endpoint} · errorcode ${errorcode ?? response.status}`,
          facts: [
            { label: 'errorcode', value: String(errorcode ?? response.status) },
            { label: 'errmsg', value: String(body.errmsg ?? '上游返回失败') },
            { label: 'dataVol', value: fmt(body.dataVol, 0) },
          ],
          error: `iFinD 返回错误 ${errorcode ?? response.status}：${String(body.errmsg ?? '请检查参数、权限或令牌状态')}`,
          raw: { request: canonicalPayload, response: response.body },
          elapsedMs: elapsed,
        });
        ctx.logger.warn('ths.ifind.run', `iFinD 实例失败：${preset.title}`, { presetId: preset.id, errorcode });
        return;
      }
      const outcome = buildIFindOutcome(preset, canonicalPayload, response.body, performance.now() - started);
      setResult(outcome);
      await saveHistory(ctx, outcome, 'ifind', preset.id, outcome.elapsedMs ?? 0);
      await reloadHistory();
      ctx.logger.info('ths.ifind.run', `iFinD 实例成功：${preset.title}`, { presetId: preset.id, endpoint: preset.endpoint, ms: Math.round(outcome.elapsedMs ?? 0) });
    } catch (error) {
      setResult({
        ok: false,
        title: preset.title,
        subtitle: `${preset.endpoint} · ${preset.gateway === 'ft' ? 'ft.10jqka.com.cn' : 'quantapi.51ifind.com'}`,
        facts: [],
        error: errorText(error),
        raw: { request: canonicalPayload },
        elapsedMs: performance.now() - started,
      });
      ctx.logger.warn('ths.ifind.run', `iFinD 实例失败：${preset.title}`, { presetId: preset.id, error: errorText(error) });
    } finally {
      setRunning(false);
    }
  };
  runRef.current = runPreset;

  useEffect(() => {
    const examples = IFIND_PRESETS.map((preset) => ({
      id: preset.id,
      title: preset.title,
      hint: preset.hint,
      apply: () => runRef.current(preset, fieldDefaults(preset.fields)),
    }));
    return ctx.examples.register('console', examples);
  }, [ctx]);

  const updateField = (key: string, nextValue: string) => {
    const next = { ...values, [key]: nextValue };
    setValues(next);
    try {
      setPayloadText(JSON.stringify(selected.build(next), null, 2));
      setJsonError(null);
    } catch {
      // 构建失败时保留字段值，运行前会给出参数错误。
    }
  };

  const runEditedPayload = async () => {
    if (running) return;
    let parsed: unknown;
    try {
      parsed = JSON.parse(payloadText);
    } catch (error) {
      setJsonError(`请求 JSON 解析失败：${errorText(error)}`);
      return;
    }
    if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) {
      setJsonError('请求 JSON 必须是一个对象');
      return;
    }
    setJsonError(null);
    setResult(null);
    setRunning(true);
    const started = performance.now();
    try {
      let current = statuses;
      if (!current) {
        current = await ctx.network.secretStatus();
        setStatuses(current);
      }
      if (!parseStatus(current, 'ifind')?.configured) {
        setResult({
          ok: false,
          title: selected.title,
          subtitle: selected.endpoint,
          facts: [],
          error: '尚未配置 iFinD Token。请在左侧保存 refresh_token 或 access_token 后再运行。',
          raw: { request: parsed },
          elapsedMs: performance.now() - started,
        });
        return;
      }
      const response = await ctx.network.request({ provider: 'ifind', endpoint: selected.endpoint, payload: parsed as JsonObject });
      const body = asObject(response.body);
      const errorcode = typeof body.errorcode === 'number' ? body.errorcode : null;
      if (!response.ok || (errorcode !== null && errorcode !== 0)) {
        setResult({
          ok: false,
          title: selected.title,
          subtitle: `${selected.endpoint} · errorcode ${errorcode ?? response.status}`,
          facts: [
            { label: 'errorcode', value: String(errorcode ?? response.status) },
            { label: 'errmsg', value: String(body.errmsg ?? '上游返回失败') },
          ],
          error: `iFinD 返回错误 ${errorcode ?? response.status}：${String(body.errmsg ?? '请检查参数、权限或令牌状态')}`,
          raw: { request: parsed, response: response.body },
          elapsedMs: performance.now() - started,
        });
        return;
      }
      const outcome = buildIFindOutcome(selected, parsed as JsonObject, response.body, performance.now() - started);
      setResult(outcome);
      await saveHistory(ctx, outcome, 'ifind', selected.id, outcome.elapsedMs ?? 0);
      await reloadHistory();
      ctx.logger.info('ths.ifind.run', `iFinD 自定义实例成功：${selected.title}`, { presetId: selected.id, endpoint: selected.endpoint });
    } catch (error) {
      setResult({
        ok: false,
        title: selected.title,
        subtitle: selected.endpoint,
        facts: [],
        error: errorText(error),
        raw: { request: parsed },
        elapsedMs: performance.now() - started,
      });
    } finally {
      setRunning(false);
    }
  };

  const copyPayload = async () => {
    try {
      await ctx.export.copy(payloadText, { mode: 'plain' });
      ctx.notifications.toast({ title: '请求 JSON 已复制', description: '可粘贴到超级命令或 iFinD API Skill 的取数脚本中。', tone: 'success' });
    } catch (error) {
      ctx.notifications.toast({ title: '复制失败', description: errorText(error), tone: 'danger' });
    }
  };

  return (
    <div className="ths-layout">
        <aside className="ths-side">
          <IFindCredentialCard ctx={ctx} statuses={statuses} onStatuses={setStatuses} />
          <Card className="ths-card ths-funcs" padding="md">
            <div className="ths-section-head">
              <div>
                <div className="ths-eyebrow">函数实例 · 6 个</div>
                <h3>超级命令演练</h3>
              </div>
              <HelpTip
                label="iFinD 能力范围"
                content={
                  <>
                    <strong>债券：</strong>历史行情中的到期收益率、剩余期限、久期、凸性、全价 / 净价；<br />
                    <strong>宏观：</strong>EDB 指标序列；<br />
                    <strong>主体：</strong>财务与基础指标；<br />
                    <strong>基金：</strong>净值、业绩、资产配置、债券持仓（经专题报表 / 基础数据）；<br />
                    <strong>工具：</strong>专题报表、实时行情、基金实时估值，以及内核白名单内的组合管理。<br />
                    实际可调用范围以你的 iFinD 账号权限、额度与市场支持为准。
                  </>
                }
              />
            </div>
            <div className="ths-func-list">
              {IFIND_PRESETS.map((preset, index) => (
                <button
                  key={preset.id}
                  type="button"
                  className={`ths-func ${preset.id === selectedId ? 'is-active' : ''}`}
                  onClick={() => selectPreset(preset)}
                  disabled={running}
                  aria-pressed={preset.id === selectedId}
                  data-testid={`ths-ifind-preset-${preset.id}`}
                >
                  <span className="ths-func__index">{String(index + 1).padStart(2, '0')}</span>
                  <span className="ths-func__text"><strong>{preset.title}</strong><small>{preset.kicker}</small></span>
                  <Icon name="chevron-right" size={14} />
                </button>
              ))}
            </div>
            <div className="ths-skill-note">
              <Icon name="wand-sparkles" size={14} />
              <span>实例结构借鉴官方 <strong>iFinD API Skill</strong> 的取数路径；取数消耗你账号的权限与数据量。</span>
            </div>
          </Card>
        </aside>

        <section className="ths-main">
          <Card className="ths-console" padding="none">
            <div className="ths-console__head">
              <div>
                <div className="ths-eyebrow">Super Command console · HTTP API</div>
                <h2>{selected.title}</h2>
                <p>{selected.tagline}</p>
              </div>
              <HelpTip
                label="官方 Skill 取数方法"
                content={
                  <>
                    <strong>1 选函数：</strong>先用超级命令检索函数与指标，确认函数名与网关；<br />
                    <strong>2 查参数：</strong>在下方字段或 JSON 中填入证券代码、指标与日期；<br />
                    <strong>3 调接口：</strong>点击「运行实例」；<br />
                    <strong>4 校验：</strong>先看 <code>errorcode</code> 与 <code>dataVol</code>，再解释数值。<br />
                    官方 API Skill 不附带数据权限；取数仍使用你自己的 iFinD 账号。
                  </>
                }
              />
            </div>
            <form
              className="ths-form"
              onSubmit={(event) => {
                event.preventDefault();
                if (!running) void runEditedPayload();
              }}
            >
              <div className="ths-skill-steps" aria-label="iFinD 取数步骤">
                <span><b>1</b> 选函数</span><span className="sep">→</span>
                <span><b>2</b> 填参数</span><span className="sep">→</span>
                <span><b>3</b> 调接口</span><span className="sep">→</span>
                <span><b>4</b> 校验 errorcode / dataVol</span>
                <Badge tone={selected.gateway === 'ft' ? 'accent' : 'neutral'}>{selected.gateway === 'ft' ? '行情序列网关' : '数据网关'}</Badge>
              </div>
              <div className="ths-form__fields">
                {selected.fields.map((field) => (
                  <Field key={field.key} label={field.label} help={field.help} htmlFor={`ifind-${selected.id}-${field.key}`} className={field.wide ? 'ths-field--wide' : undefined}>
                    <Input
                      id={`ifind-${selected.id}-${field.key}`}
                      value={values[field.key] ?? ''}
                      placeholder={field.placeholder}
                      spellCheck={false}
                      onChange={(event) => updateField(field.key, event.target.value)}
                    />
                  </Field>
                ))}
              </div>
              <div className="ths-json-field">
                <div className="ths-json-field__label">
                  <label htmlFor="ths-ifind-payload">请求 JSON（可编辑，高级参数以这里为准）</label>
                  <span className="ths-endpoint-tag">POST /api/v1/{selected.endpoint}</span>
                </div>
                <Textarea
                  id="ths-ifind-payload"
                  rows={8}
                  spellCheck={false}
                  value={payloadText}
                  onChange={(event) => {
                    setPayloadText(event.target.value);
                    setJsonError(null);
                  }}
                />
                {jsonError ? <p className="ths-form-error" role="alert">{jsonError}</p> : null}
              </div>
              <div className="ths-form__footer">
                <code className="ths-request-tag">{selected.endpoint}</code>
                <div className="ths-form__actions">
                  {ctx.hasPermission('clipboard') ? (
                    <Button variant="ghost" size="md" leadingIcon={<Icon name="copy" size={14} />} onClick={() => void copyPayload()} disabled={running}>
                      复制 JSON
                    </Button>
                  ) : null}
                  <Button
                    variant="secondary"
                    size="md"
                    onClick={() => {
                      selectPreset(selected);
                      setPayloadText(JSON.stringify(selected.build(fieldDefaults(selected.fields)), null, 2));
                    }}
                    disabled={running}
                  >
                    重置参数
                  </Button>
                  <Button variant="primary" size="md" type="submit" loading={running} data-testid="ths-ifind-run">运行实例</Button>
                </div>
              </div>
            </form>
            <div className="ths-result-wrap">
              <ResultPanel
                result={result}
                running={running}
                idleTitle="选一个 iFinD 实例开始"
                idleHint="点左侧函数，或点右上角「随机实例」；没有 Token 时也可以先查看参数结构与功能说明。"
              />
            </div>
          </Card>
          <HistoryCard title="最近 iFinD 演练" items={history} />
        </section>
    </div>
  );
}

/* ────────────────────────────── 统一插件工作区 ────────────────────────────── */

function TonghuashunWorkspace({ ctx }: PanelProps) {
  const [channel, setChannel] = useState<Provider>('fuyao');

  return (
    <div className="page ths-page">
      <PageHeader
        eyebrow="同花顺数据 · 固收工作台"
        title="同花顺数据"
        meta={<Badge tone="neutral">双通道取数</Badge>}
        help={
          <>
            <strong>一个插件，两种取数通道。</strong>
            打开「同花顺数据」后，在上方选择本次使用的通道：<strong>API Key</strong> 走 Fuyao REST，<strong>Token</strong> 走 iFinD 超级命令 / HTTP API。
            <br />
            两套凭据、实例与演练记录相互独立；有哪个凭据就用哪个通道。
          </>
        }
        helpLabel="关于同花顺数据"
      />
      <div className="ths-channel-bar">
        <SegmentedControl<Provider>
          value={channel}
          onChange={setChannel}
          ariaLabel="选择同花顺数据取数通道"
          options={[
            { value: 'fuyao', label: 'API Key', icon: <Icon name="database" size={14} />, title: 'Fuyao REST · 使用同花顺 API Key' },
            { value: 'ifind', label: 'Token', icon: <Icon name="terminal" size={14} />, title: 'iFinD HTTP API · 使用 Token' },
          ]}
        />
        <span className="ths-channel-note">
          {channel === 'fuyao'
            ? 'Fuyao REST · 国债期货、指数、ETF、基金、披露持仓与主体数据'
            : 'iFinD HTTP API · 债券行情、宏观 EDB、专题报表与基金估值'}
        </span>
      </div>
      {channel === 'fuyao' ? <FuyaoWorkspace ctx={ctx} /> : <IFindWorkspace ctx={ctx} />}
    </div>
  );
}

/* ────────────────────────────── 插件导出 ────────────────────────────── */

export default definePlugin({
  panels: {
    console: TonghuashunWorkspace,
  },
});
