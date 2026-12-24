import { useCallback, useEffect, useRef, useState } from 'react';
import {
  definePlugin,
  type JsonObject,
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
  SectionHeading,
  SegmentedControl,
  Select,
  Spinner,
  type DataTableColumn,
} from '@workbench/ui';

/* ───────────────────────────── 基础工具 ───────────────────────────── */

type OfficialProvider = 'chinabond' | 'shch';
type Obj = Record<string, unknown>;

interface ReportMeta {
  code: string;
  name: string;
}

interface BinaryFile {
  filename: string;
  base64: string;
  bytes: number;
}

interface ParsedSheet {
  name: string;
  rows: string[][];
  maxCols: number;
}

interface ParsedWorkbook {
  sheets: ParsedSheet[];
}

interface Attachment {
  name: string;
  url: string;
  provider: OfficialProvider;
}

interface CbResearchItem {
  title: string;
  url: string;
  date: string;
}

interface CbResearchDetail {
  title: string;
  paragraphs: string[];
  tables: string[][][];
  attachments: Attachment[];
  url: string;
}

interface CbSettleItem {
  title: string;
  url: string;
  date: string;
}

interface ShchMonthlyItem {
  id: string;
  title: string;
  fileName: string;
  kind: string;
  downloadUrl: string;
  pageUrl: string;
  date: string;
}

interface ShchAnalysisItem {
  title: string;
  url: string;
  date: string;
}

interface ShchDisclosureItem {
  title: string;
  url: string;
  date: string;
}

const NUMERIC_RE = /^-?\d+(\.\d+)?$/;
const ATTACHMENT_RE = /\.(pdf|xlsx?|docx?|zip)$/i;

function obj(value: unknown): Obj | null {
  return value && typeof value === 'object' && !Array.isArray(value) ? (value as Obj) : null;
}

function arr(value: unknown): unknown[] {
  return Array.isArray(value) ? value : [];
}

function text(value: unknown, fallback = ''): string {
  return typeof value === 'string' ? value : fallback;
}

function numberValue(value: unknown, fallback = 0): number {
  return typeof value === 'number' && Number.isFinite(value) ? value : fallback;
}

function errorText(error: unknown): string {
  if (error && typeof error === 'object' && 'message' in error) {
    const message = (error as { message?: unknown }).message;
    if (typeof message === 'string' && message.trim()) return message;
  }
  return String(error);
}

async function callApi(
  ctx: PluginContext,
  provider: OfficialProvider,
  endpoint: string,
  payload?: JsonObject,
): Promise<unknown> {
  const response = await ctx.network.request({ provider, endpoint, payload });
  if (!response.ok) throw new Error(`官方接口返回 HTTP ${response.status}`);
  return response.body;
}

function parseBinary(value: unknown): BinaryFile {
  const record = obj(value);
  const base64 = text(record?.base64);
  if (!base64) throw new Error('官方文件响应缺少 base64 数据');
  return {
    filename: text(record?.filename, 'official-attachment'),
    base64,
    bytes: numberValue(record?.bytes, 0),
  };
}

function extOf(name: string): string {
  const match = /\.([a-z0-9]+)$/i.exec(name.trim());
  return match?.[1]?.toLowerCase() ?? '';
}

type ExportExt = 'pdf' | 'xlsx' | 'xls' | 'docx' | 'doc' | 'zip' | 'txt';

function exportFormatFor(name: string): ExportExt {
  const ext = extOf(name);
  if (ext === 'pdf' || ext === 'xlsx' || ext === 'xls' || ext === 'docx' || ext === 'doc' || ext === 'zip') {
    return ext;
  }
  return 'txt';
}

function pad2(value: number): string {
  return String(value).padStart(2, '0');
}

function shiftMonth(year: number, month: number, delta: number): { year: number; month: number } {
  const total = year * 12 + (month - 1) + delta;
  return { year: Math.floor(total / 12), month: ((total % 12) + 12) % 12 + 1 };
}

function parseHtml(html: string): Document {
  return new DOMParser().parseFromString(html, 'text/html');
}

function resolveUrl(base: string, href: string): string | null {
  try {
    return new URL(href, base).toString();
  } catch {
    return null;
  }
}

function decodeSegment(value: string): string {
  try {
    return decodeURIComponent(value);
  } catch {
    return value;
  }
}

function fileNameFromUrl(url: string, fallback = '官方附件'): string {
  try {
    const parsed = new URL(url);
    const name = decodeSegment(parsed.pathname.split('/').pop() ?? '');
    return name || fallback;
  } catch {
    return fallback;
  }
}

function formatCell(raw: string): string {
  const value = raw.trim();
  if (!value) return '';
  if (NUMERIC_RE.test(value)) {
    if (!value.includes('.') && value.replace(/^-/, '').length >= 6) return value;
    const numeric = Number(value);
    if (Number.isFinite(numeric)) {
      return numeric.toLocaleString('zh-CN', { maximumFractionDigits: 4 });
    }
  }
  return raw;
}

function colLetter(index: number): string {
  let current = index;
  let label = '';
  while (current >= 0) {
    label = String.fromCharCode(65 + (current % 26)) + label;
    current = Math.floor(current / 26) - 1;
  }
  return label;
}

function gridColumns(maxCols: number, rows: string[][]): DataTableColumn<string[]>[] {
  return Array.from({ length: maxCols }, (_, index) => {
    const nonEmpty = rows.map((row) => (row[index] ?? '').trim()).filter(Boolean);
    const numeric = nonEmpty.length > 0 && nonEmpty.every((value) => NUMERIC_RE.test(value));
    return {
      key: `c${index}`,
      header: colLetter(index),
      align: numeric ? 'right' : 'left',
      render: (row: string[]) => formatCell(row[index] ?? ''),
    };
  });
}

/* ───────────────────────────── XLSX 解析 ───────────────────────────── */

interface ZipEntry {
  name: string;
  method: number;
  compressed: Uint8Array;
}

function readZipEntries(buffer: Uint8Array): Map<string, ZipEntry> {
  const view = new DataView(buffer.buffer, buffer.byteOffset, buffer.byteLength);
  const u16 = (offset: number) => view.getUint16(offset, true);
  const u32 = (offset: number) => view.getUint32(offset, true);
  let eocd = -1;
  for (let index = buffer.length - 22; index >= Math.max(0, buffer.length - 65557); index -= 1) {
    if (u32(index) === 0x06054b50) {
      eocd = index;
      break;
    }
  }
  if (eocd < 0) throw new Error('不是有效的 XLSX（ZIP）文件');
  const count = u16(eocd + 10);
  let pointer = u32(eocd + 16);
  const decoder = new TextDecoder('utf-8');
  const entries = new Map<string, ZipEntry>();
  for (let index = 0; index < count; index += 1) {
    if (u32(pointer) !== 0x02014b50) break;
    const method = u16(pointer + 10);
    const compressedSize = u32(pointer + 20);
    const nameLength = u16(pointer + 28);
    const extraLength = u16(pointer + 30);
    const commentLength = u16(pointer + 32);
    const localOffset = u32(pointer + 42);
    const name = decoder.decode(buffer.subarray(pointer + 46, pointer + 46 + nameLength));
    if (u32(localOffset) === 0x04034b50) {
      const localNameLength = u16(localOffset + 26);
      const localExtraLength = u16(localOffset + 28);
      const dataStart = localOffset + 30 + localNameLength + localExtraLength;
      entries.set(name, { name, method, compressed: buffer.subarray(dataStart, dataStart + compressedSize) });
    }
    pointer += 46 + nameLength + extraLength + commentLength;
  }
  return entries;
}

async function inflateRaw(data: Uint8Array): Promise<Uint8Array> {
  const Decompressor = (globalThis as unknown as {
    DecompressionStream?: new (format: string) => TransformStream<Uint8Array, Uint8Array>;
  }).DecompressionStream;
  if (!Decompressor) throw new Error('当前 WebView 不支持解压 XLSX');
  const stream = new Blob([data as unknown as BlobPart]).stream().pipeThrough(new Decompressor('deflate-raw'));
  return new Uint8Array(await new Response(stream).arrayBuffer());
}

function parseXml(source: string): Document {
  const doc = new DOMParser().parseFromString(source, 'application/xml');
  if (doc.getElementsByTagName('parsererror').length > 0) throw new Error('XLSX 中的 XML 解析失败');
  return doc;
}

async function parseXlsx(base64: string): Promise<ParsedWorkbook> {
  const raw = Uint8Array.from(atob(base64), (ch) => ch.charCodeAt(0));
  const zip = readZipEntries(raw);
  const readEntry = async (name: string): Promise<Uint8Array | null> => {
    const entry = zip.get(name);
    if (!entry) return null;
    if (entry.method === 0) return entry.compressed.slice();
    if (entry.method === 8) return inflateRaw(entry.compressed);
    throw new Error(`不支持的 ZIP 压缩方式：${entry.method}`);
  };
  const textOf = (bytes: Uint8Array) => new TextDecoder('utf-8').decode(bytes);
  const workbookBytes = await readEntry('xl/workbook.xml');
  if (!workbookBytes) throw new Error('XLSX 缺少 workbook.xml');
  const workbookDoc = parseXml(textOf(workbookBytes));

  const rels = new Map<string, string>();
  const relsBytes = await readEntry('xl/_rels/workbook.xml.rels');
  if (relsBytes) {
    const relsDoc = parseXml(textOf(relsBytes));
    for (const rel of Array.from(relsDoc.getElementsByTagName('Relationship'))) {
      const id = rel.getAttribute('Id');
      let target = rel.getAttribute('Target') ?? '';
      if (!id || !target) continue;
      if (target.startsWith('/')) target = target.slice(1);
      else if (!target.startsWith('xl/')) target = `xl/${target}`;
      rels.set(id, target);
    }
  }

  const shared: string[] = [];
  const sharedBytes = await readEntry('xl/sharedStrings.xml');
  if (sharedBytes) {
    const sharedDoc = parseXml(textOf(sharedBytes));
    for (const si of Array.from(sharedDoc.getElementsByTagName('si'))) {
      shared.push(
        Array.from(si.getElementsByTagName('t'))
          .map((node) => node.textContent ?? '')
          .join(''),
      );
    }
  }

  const sheets: ParsedSheet[] = [];
  const sheetNodes = Array.from(workbookDoc.getElementsByTagName('sheet'));
  for (let index = 0; index < sheetNodes.length; index += 1) {
    const node = sheetNodes[index];
    if (!node) continue;
    const name = node.getAttribute('name') ?? `工作表${index + 1}`;
    const relationId =
      node.getAttribute('r:id') ??
      node.getAttributeNS('http://schemas.openxmlformats.org/officeDocument/2006/relationships', 'id') ??
      '';
    const target = rels.get(relationId) ?? `xl/worksheets/sheet${index + 1}.xml`;
    const sheetBytes = await readEntry(target);
    if (!sheetBytes) continue;
    const sheetDoc = parseXml(textOf(sheetBytes));
    const rows: string[][] = [];
    let maxCols = 0;
    for (const rowNode of Array.from(sheetDoc.getElementsByTagName('row'))) {
      const row: string[] = [];
      let fallbackColumn = 0;
      for (const cell of Array.from(rowNode.children)) {
        if (cell.localName !== 'c' && cell.tagName !== 'c') continue;
        const reference = cell.getAttribute('r') ?? '';
        const letters = reference.replace(/[^A-Z]/gi, '').toUpperCase();
        let column = fallbackColumn;
        if (letters) {
          column = 0;
          for (const ch of letters) column = column * 26 + (ch.charCodeAt(0) - 64);
          column -= 1;
        }
        fallbackColumn = column + 1;
        while (row.length <= column) row.push('');
        const type = cell.getAttribute('t') ?? '';
        let value = '';
        if (type === 'inlineStr') {
          value = Array.from(cell.getElementsByTagName('t'))
            .map((item) => item.textContent ?? '')
            .join('');
        } else {
          const valueNode = cell.getElementsByTagName('v')[0];
          const rawValue = valueNode?.textContent ?? '';
          if (type === 's') value = shared[Number(rawValue)] ?? '';
          else if (type === 'b') value = rawValue === '1' ? 'TRUE' : 'FALSE';
          else value = rawValue;
        }
        row[column] = value;
      }
      let last = row.length - 1;
      while (last >= 0 && (row[last] ?? '').trim() === '') last -= 1;
      if (last >= 0) {
        const trimmed = row.slice(0, last + 1);
        maxCols = Math.max(maxCols, trimmed.length);
        rows.push(trimmed);
      }
    }
    const normalized = rows.map((row) => {
      const copy = row.slice();
      while (copy.length < maxCols) copy.push('');
      return copy;
    });
    sheets.push({ name, rows: normalized, maxCols });
  }
  if (sheets.length === 0) throw new Error('XLSX 中没有可读取的工作表');
  return { sheets };
}

function WorkbookTable({
  workbook,
  sheetIndex,
  onSheetChange,
}: {
  workbook: ParsedWorkbook;
  sheetIndex: number;
  onSheetChange: (index: number) => void;
}) {
  const safeIndex = Math.min(Math.max(sheetIndex, 0), workbook.sheets.length - 1);
  const sheet = workbook.sheets[safeIndex];
  if (!sheet) return null;
  const columns = gridColumns(sheet.maxCols, sheet.rows);
  return (
    <div className="wb-stack wb-stack--tight">
      {workbook.sheets.length > 1 ? (
        <SegmentedControl
          value={String(safeIndex)}
          onChange={(value) => onSheetChange(Number(value))}
          options={workbook.sheets.map((item, index) => ({ value: String(index), label: item.name }))}
          ariaLabel="选择工作表"
          size="sm"
        />
      ) : null}
      <DataTable
        columns={columns}
        rows={sheet.rows}
        getRowKey={(_row, index) => String(index)}
        empty="该工作表为空"
        ariaLabel={`${sheet.name} 数据表`}
      />
      <p className="wb-muted">
        工作表：{sheet.name} · {sheet.rows.length} 行 · 列标题 A/B/C… 对应原表列序。数值最多显示 4 位小数，下载原文件可查看完整精度与原始格式。
      </p>
    </div>
  );
}

/* ───────────────────────────── 页面解析 ───────────────────────────── */

function parseCbMonthlyList(value: unknown): ReportMeta[] {
  const body = obj(value);
  return arr(body?.items)
    .map((item) => {
      const record = obj(item);
      const code = text(record?.code).trim();
      if (!code) return null;
      return { code, name: text(record?.name, code) };
    })
    .filter((item): item is ReportMeta => item !== null);
}

function parseShchMonthlyList(value: unknown): ShchMonthlyItem[] {
  const body = obj(value);
  return arr(body?.items)
    .map((item) => {
      const record = obj(item);
      const url = text(record?.downloadUrl);
      if (!url) return null;
      return {
        id: text(record?.id),
        title: text(record?.title, text(record?.fileName, '月度统计报表')),
        fileName: text(record?.fileName, '附件'),
        kind: text(record?.kind, 'other'),
        downloadUrl: url,
        pageUrl: text(record?.pageUrl),
        date: text(record?.date),
      };
    })
    .filter((item): item is ShchMonthlyItem => item !== null);
}

function extractTablesFromDoc(doc: Document, scope: Element | null): string[][][] {
  const tables: string[][][] = [];
  for (const table of Array.from((scope ?? doc).querySelectorAll('table'))) {
    const rows: string[][] = [];
    for (const rowNode of Array.from(table.querySelectorAll('tr'))) {
      const row: string[] = [];
      for (const cell of Array.from(rowNode.querySelectorAll('th,td'))) {
        row.push((cell.textContent ?? '').replace(/\s+/g, ' ').trim());
        const span = Number(cell.getAttribute('colspan') ?? '1');
        if (Number.isFinite(span) && span > 1) {
          for (let extra = 1; extra < Math.min(span, 30); extra += 1) row.push('');
        }
      }
      if (row.some((cell) => cell !== '')) rows.push(row);
    }
    if (rows.length > 0) {
      const width = rows.reduce((max, row) => Math.max(max, row.length), 0);
      for (const row of rows) while (row.length < width) row.push('');
      tables.push(rows);
    }
  }
  return tables;
}

function cleanTitle(value: string): string {
  return value.replace(/\s+/g, ' ').trim();
}

function extractAttachments(doc: Document, baseUrl: string, provider: OfficialProvider): Attachment[] {
  const order: string[] = [];
  const names = new Map<string, string>();
  for (const anchor of Array.from(doc.querySelectorAll('a[href]'))) {
    const href = anchor.getAttribute('href') ?? '';
    if (!href || href.startsWith('#') || /^javascript:/i.test(href)) continue;
    const resolved = resolveUrl(baseUrl, href);
    if (!resolved || !ATTACHMENT_RE.test(resolved.split('?')[0] ?? resolved)) continue;
    const fallback = fileNameFromUrl(resolved, '官方附件');
    const label = cleanTitle(anchor.getAttribute('download') ?? '') || cleanTitle(anchor.textContent ?? '');
    const candidate =
      label && label.length <= 160 && !/^(下载|查看|预览|附件)$/.test(label) && ATTACHMENT_RE.test(label)
        ? label
        : fallback;
    if (!names.has(resolved)) {
      order.push(resolved);
      names.set(resolved, candidate);
    } else {
      const current = names.get(resolved) ?? '';
      if ((current === fallback || /^P\d+/i.test(current)) && candidate !== fallback) {
        names.set(resolved, candidate);
      }
    }
  }
  return order.map((url) => ({ name: names.get(url) ?? fileNameFromUrl(url), url, provider }));
}

function extractScriptAttachments(html: string, provider: OfficialProvider): Attachment[] {
  const unescapeJs = (value: string) => value.replace(/\\(["'\\/])/g, '$1');
  const filesMatch = /var\s+fileNames\s*=\s*(['"])([\s\S]*?)\1\s*;/.exec(html);
  if (!filesMatch) return [];
  const descMatch = /var\s+descNames\s*=\s*(['"])([\s\S]*?)\1\s*;/.exec(html);
  const files = unescapeJs(filesMatch[2] ?? '')
    .split(';;')
    .map((item) => item.trim())
    .filter(Boolean);
  const descriptions = descMatch
    ? unescapeJs(descMatch[2] ?? '')
        .split(';;')
        .map((item) => item.trim())
    : [];
  const attachments: Attachment[] = [];
  files.forEach((file, index) => {
    const baseName = file.split('/').pop() ?? '';
    if (!baseName || !ATTACHMENT_RE.test(baseName)) return;
    const resolved = `https://www.shclearing.com.cn/wcm/shch/pages/client/download/download.jsp?FileName=${encodeURIComponent(baseName)}`;
    attachments.push({
      name: descriptions[index] || fileNameFromUrl(resolved, '官方附件'),
      url: resolved,
      provider,
    });
  });
  return attachments;
}

function mergeAttachments(primary: Attachment[], extra: Attachment[]): Attachment[] {
  const seen = new Set(primary.map((item) => item.url));
  const merged = [...primary];
  for (const item of extra) {
    if (seen.has(item.url)) continue;
    seen.add(item.url);
    merged.push(item);
  }
  return merged;
}

function extractParagraphs(doc: Document): string[] {
  const root = doc.querySelector('#hiddenContent') ?? doc.querySelector('.allDetailBox') ?? doc.body;
  if (!root) return [];
  const blocks = Array.from(root.querySelectorAll('p, li, h1, h2, h3, h4, h5, h6'));
  const paragraphs: string[] = [];
  for (const block of blocks) {
    const value = cleanTitle(block.textContent ?? '');
    if (value) paragraphs.push(value);
  }
  if (paragraphs.length === 0) {
    const fallback = cleanTitle(root.textContent ?? '');
    if (fallback) paragraphs.push(fallback);
  }
  return paragraphs;
}

function parseCbResearchList(html: string, baseUrl: string): CbResearchItem[] {
  const doc = parseHtml(html);
  const seen = new Set<string>();
  const items: CbResearchItem[] = [];
  for (const anchor of Array.from(doc.querySelectorAll('a[href]'))) {
    const href = anchor.getAttribute('href') ?? '';
    const resolved = resolveUrl(baseUrl, href);
    if (!resolved) continue;
    const match = /\/yjfx\/.+?\/t(\d{4})(\d{2})(\d{2})_\d+\.html$/.exec(resolved);
    if (!match || seen.has(resolved)) continue;
    const title = cleanTitle(anchor.getAttribute('title') ?? '') || cleanTitle(anchor.textContent ?? '');
    if (!title) continue;
    seen.add(resolved);
    items.push({ title, url: resolved, date: `${match[1]}-${match[2]}-${match[3]}` });
  }
  return items;
}

function parseCbResearchDetail(html: string, url: string, fallbackTitle: string): CbResearchDetail {
  const doc = parseHtml(html);
  const title =
    cleanTitle(doc.querySelector('.allDetailTitle')?.textContent ?? '') ||
    cleanTitle(doc.querySelector('#title')?.textContent ?? '') ||
    fallbackTitle;
  const contentRoot = doc.querySelector('#hiddenContent');
  return {
    title,
    paragraphs: extractParagraphs(doc),
    tables: extractTablesFromDoc(doc, contentRoot),
    attachments: extractAttachments(doc, url, 'chinabond'),
    url,
  };
}

function parseCbSettlementList(html: string, baseUrl: string): CbSettleItem[] {
  const doc = parseHtml(html);
  const seen = new Set<string>();
  const items: CbSettleItem[] = [];
  for (const anchor of Array.from(doc.querySelectorAll('a[href]'))) {
    const resolved = resolveUrl(baseUrl, anchor.getAttribute('href') ?? '');
    if (!resolved) continue;
    const match = /\/tjsj_jsrb_ath\/\d{6}\/t(\d{4})(\d{2})(\d{2})_\d+\.html$/.exec(resolved);
    if (!match || seen.has(resolved)) continue;
    const title = cleanTitle(anchor.getAttribute('title') ?? '') || cleanTitle(anchor.textContent ?? '');
    if (!title || !/结算日报|交易结算/.test(title)) continue;
    seen.add(resolved);
    items.push({ title, url: resolved, date: `${match[1]}-${match[2]}-${match[3]}` });
  }
  return items;
}

function parseShchAnalysisList(html: string, baseUrl: string): ShchAnalysisItem[] {
  const doc = parseHtml(html);
  const seen = new Set<string>();
  const items: ShchAnalysisItem[] = [];
  for (const anchor of Array.from(doc.querySelectorAll('a[href]'))) {
    const resolved = resolveUrl(baseUrl, anchor.getAttribute('href') ?? '');
    if (!resolved || !/\/cpyyw\/ywsj\/ywfx\/\d{6}\/t\d{8}_\d+\.html$/.test(resolved)) continue;
    const title = cleanTitle(anchor.querySelector('p')?.textContent ?? '') || cleanTitle(anchor.textContent ?? '');
    if (!title.includes('运行分析') || seen.has(resolved)) continue;
    seen.add(resolved);
    const container = anchor.closest('.news_details') ?? anchor.parentElement;
    const dateMatch = /(\d{4}-\d{2}-\d{2})/.exec(container?.textContent ?? '');
    const fallbackDate = /\/t(\d{4})(\d{2})(\d{2})_/.exec(resolved);
    items.push({
      title,
      url: resolved,
      date: dateMatch?.[1] ?? (fallbackDate ? `${fallbackDate[1]}-${fallbackDate[2]}-${fallbackDate[3]}` : ''),
    });
  }
  return items;
}

function parseShchAnalysisDetail(html: string, url: string, fallbackTitle: string): CbResearchDetail {
  const doc = parseHtml(html);
  const title = cleanTitle(doc.title ?? '') && cleanTitle(doc.title ?? '') !== '上海清算所'
    ? cleanTitle(doc.title ?? '')
    : fallbackTitle;
  return {
    title,
    paragraphs: [],
    tables: [],
    attachments: mergeAttachments(
      extractAttachments(doc, url, 'shch'),
      extractScriptAttachments(html, 'shch'),
    ),
    url,
  };
}

function parseShchDisclosureList(value: unknown): { items: ShchDisclosureItem[]; total: number; licenceCode: string; ok: boolean } {
  const body = obj(value);
  const ok = body?.success === true;
  const items = arr(body?.root)
    .map((item) => {
      const record = obj(item);
      const url = text(record?.url);
      if (!url) return null;
      return {
        title: text(record?.title, '未命名披露'),
        url,
        date: text(record?.publishDate),
      };
    })
    .filter((item): item is ShchDisclosureItem => item !== null);
  return {
    items,
    total: numberValue(body?.totalProperty, 0),
    licenceCode: text(body?.licenceCode),
    ok,
  };
}

function parseShchDisclosureDetail(html: string, url: string, fallbackTitle: string): CbResearchDetail {
  const doc = parseHtml(html);
  const pageTitle = cleanTitle(doc.title ?? '');
  return {
    title: fallbackTitle || (pageTitle !== '上海清算所' ? pageTitle : '披露详情'),
    paragraphs: [],
    tables: [],
    attachments: mergeAttachments(
      extractAttachments(doc, url, 'shch'),
      extractScriptAttachments(html, 'shch'),
    ),
    url,
  };
}

/* ───────────────────────────── 通用展示组件 ───────────────────────────── */

function TableGrid({ rows, ariaLabel }: { rows: string[][]; ariaLabel: string }) {
  const maxCols = rows.reduce((max, row) => Math.max(max, row.length), 0);
  if (maxCols === 0) return null;
  return (
    <DataTable
      columns={gridColumns(maxCols, rows)}
      rows={rows}
      getRowKey={(_row, index) => String(index)}
      ariaLabel={ariaLabel}
      empty="暂无表格内容"
    />
  );
}

function AttachmentList({
  ctx,
  attachments,
}: {
  ctx: PluginContext;
  attachments: Attachment[];
}) {
  const [busy, setBusy] = useState('');
  const [error, setError] = useState('');
  const download = async (att: Attachment) => {
    setBusy(att.url);
    setError('');
    try {
      const body = await callApi(ctx, att.provider, 'attachment', { url: att.url, filename: att.name });
      const file = parseBinary(body);
      const filename = att.name || file.filename;
      const result = await ctx.export.save({
        filename,
        format: exportFormatFor(filename),
        content: file.base64,
        encoding: 'base64',
      });
      ctx.notifications.toast({ title: '附件已保存', description: result.path, tone: 'success' });
    } catch (cause) {
      setError(errorText(cause));
    } finally {
      setBusy('');
    }
  };
  if (attachments.length === 0) {
    return <p className="wb-muted">该页面没有可直接下载的 PDF / Office 附件。</p>;
  }
  return (
    <div className="wb-stack wb-stack--tight">
      <div className="wb-list">
        {attachments.map((att) => (
          <div className="wb-list-item" key={att.url}>
            <div className="wb-list-item__main">
              <span className="wb-list-item__title">{att.name}</span>
              <span className="wb-list-item__meta">{att.url}</span>
            </div>
            <Button
              variant="secondary"
              size="sm"
              leadingIcon={<Icon name="download" size={14} />}
              loading={busy === att.url}
              onClick={() => void download(att)}
            >
              下载
            </Button>
          </div>
        ))}
      </div>
      {error ? (
        <Callout tone="danger" title="下载失败">
          {error}
        </Callout>
      ) : null}
    </div>
  );
}

function Paragraphs({ paragraphs }: { paragraphs: string[] }) {
  if (paragraphs.length === 0) return null;
  return (
    <div className="wb-stack wb-stack--tight">
      {paragraphs.map((paragraph, index) => (
        <p key={`${index}-${paragraph.slice(0, 16)}`} className="wb-text">
          {paragraph}
        </p>
      ))}
    </div>
  );
}

/* ───────────────────────────── 中债登 · 统计月报 / 专项统计 ───────────────────────────── */

function CbMonthlyBrowser({ ctx, kind, refreshTick }: { ctx: PluginContext; kind: 'T' | 'Z'; refreshTick: number }) {
  const [year, setYear] = useState('2026');
  const [month, setMonth] = useState('11');
  const [latest, setLatest] = useState<{ year: string; month: string } | null>(null);
  const [reports, setReports] = useState<ReportMeta[]>([]);
  const [listLoading, setListLoading] = useState(false);
  const [listError, setListError] = useState('');
  const [selectedCode, setSelectedCode] = useState('');
  const [workbook, setWorkbook] = useState<ParsedWorkbook | null>(null);
  const [sheetIndex, setSheetIndex] = useState(0);
  const [reportTitle, setReportTitle] = useState('');
  const [reportLoading, setReportLoading] = useState(false);
  const [reportError, setReportError] = useState('');
  const [reportNote, setReportNote] = useState('');
  const [downloadBusy, setDownloadBusy] = useState('');
  const [downloadError, setDownloadError] = useState('');
  const listToken = useRef(0);
  const reportToken = useRef(0);

  const loadReport = useCallback(
    async (code: string, name: string, targetYear: string, targetMonth: string) => {
      const token = ++reportToken.current;
      setSelectedCode(code);
      setReportTitle(`${targetYear}年${targetMonth}月 · ${name}（${code}）`);
      setWorkbook(null);
      setSheetIndex(0);
      setReportError('');
      setReportNote('');
      setDownloadError('');
      setReportLoading(true);
      try {
        const body = await callApi(ctx, 'chinabond', 'monthly_file', {
          kind,
          year: targetYear,
          month: targetMonth,
          code,
          format: 'xlsx',
        });
        if (token !== reportToken.current) return;
        const file = parseBinary(body);
        const ext = extOf(file.filename);
        if (ext !== 'xlsx' || !file.base64.startsWith('UEs')) {
          setReportNote('该月份为 2015-08 及以前的旧版报表格式，暂不支持在线解析；可点击「下载 Excel」保存原文件。');
          return;
        }
        const parsed = await parseXlsx(file.base64);
        if (token !== reportToken.current) return;
        setWorkbook(parsed);
        setSheetIndex(0);
      } catch (cause) {
        if (token === reportToken.current) setReportError(errorText(cause));
      } finally {
        if (token === reportToken.current) setReportLoading(false);
      }
    },
    [ctx, kind],
  );

  const loadList = useCallback(
    async (targetYear: string, targetMonth: string) => {
      const token = ++listToken.current;
      setListLoading(true);
      setListError('');
      setReports([]);
      setSelectedCode('');
      setReportTitle('');
      setWorkbook(null);
      setReportError('');
      setReportNote('');
      try {
        const body = await callApi(ctx, 'chinabond', 'monthly_list', {
          kind,
          year: targetYear,
          month: targetMonth,
        });
        if (token !== listToken.current) return;
        const items = parseCbMonthlyList(body);
        setReports(items);
        const first = items[0];
        if (first) {
          void loadReport(first.code, first.name, targetYear, targetMonth);
        }
      } catch (cause) {
        if (token === listToken.current) setListError(errorText(cause));
      } finally {
        if (token === listToken.current) setListLoading(false);
      }
    },
    [ctx, kind, loadReport],
  );

  const loadLatest = useCallback(async () => {
    const token = ++listToken.current;
    setListLoading(true);
    setListError('');
    try {
      const body = await callApi(ctx, 'chinabond', 'monthly_range', { kind });
      if (token !== listToken.current) return;
      const record = obj(body);
      const end = text(record?.end);
      if (end.length < 6) throw new Error('未能读取官方最新月份');
      const targetYear = end.slice(0, 4);
      const targetMonth = end.slice(4, 6);
      setLatest({ year: targetYear, month: targetMonth });
      setYear(targetYear);
      setMonth(targetMonth);
      void loadList(targetYear, targetMonth);
    } catch (cause) {
      if (token === listToken.current) {
        setListLoading(false);
        setListError(errorText(cause));
      }
    }
  }, [ctx, kind, loadList]);

  useEffect(() => {
    void loadLatest();
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [kind, refreshTick]);

  const changeYear = (value: string) => {
    setYear(value);
    void loadList(value, month);
  };
  const changeMonth = (value: string) => {
    setMonth(value);
    void loadList(year, value);
  };

  const downloadReport = async (code: string, name: string, format: 'xlsx' | 'pdf') => {
    const key = `${format}-${code}`;
    setDownloadBusy(key);
    setDownloadError('');
    try {
      const body = await callApi(ctx, 'chinabond', 'monthly_file', {
        kind,
        year,
        month,
        code,
        format,
      });
      const file = parseBinary(body);
      const ext = extOf(file.filename) || format;
      const filename = `中债登-${name}-${year}${month}.${ext}`;
      const result = await ctx.export.save({
        filename,
        format: exportFormatFor(filename),
        content: file.base64,
        encoding: 'base64',
      });
      ctx.notifications.toast({ title: '报表已保存', description: result.path, tone: 'success' });
    } catch (cause) {
      setDownloadError(errorText(cause));
    } finally {
      setDownloadBusy('');
    }
  };

  const latestYear = Number(latest?.year ?? year);
  const years = Array.from({ length: Math.max(1, latestYear - 2015 + 1) }, (_, index) => String(latestYear - index));
  if (!years.includes(year)) years.push(year);
  const months = Array.from({ length: 12 }, (_, index) => pad2(index + 1));
  const reportColumns: DataTableColumn<ReportMeta>[] = [
    { key: 'code', header: '编号', width: '72px', render: (row) => row.code },
    { key: 'name', header: '报表名称', render: (row) => row.name },
    {
      key: 'actions',
      header: '操作',
      width: '190px',
      render: (row) => (
        <div className="wb-row">
          <Button
            variant={selectedCode === row.code ? 'primary' : 'secondary'}
            size="sm"
            loading={reportLoading && selectedCode === row.code}
            onClick={() => void loadReport(row.code, row.name, year, month)}
          >
            查看
          </Button>
          <Button
            variant="ghost"
            size="sm"
            leadingIcon={<Icon name="download" size={13} />}
            loading={downloadBusy === `xlsx-${row.code}`}
            onClick={() => void downloadReport(row.code, row.name, 'xlsx')}
          >
            Excel
          </Button>
        </div>
      ),
    },
  ];

  return (
    <div className="wb-stack">
      <Card className="wb-stack">
        <SectionHeading
          title={kind === 'T' ? '统计月报' : '专项统计'}
          description={
            kind === 'T'
              ? '官方公开的月度统计报表，含债券业务总览、发行、付息兑付、托管、持有者结构与交易结算；XLSX 原表在线解析。'
              : '官方专项统计报表，含境外投资者、绿色债券投向、关键期限国债收益率等专题；按月份发布。'
          }
          actions={
            <div className="wb-row">
              {latest ? (
                <Badge tone="success" dot>
                  最新 {latest.year}-{latest.month}
                </Badge>
              ) : null}
              <Button
                variant="secondary"
                size="sm"
                leadingIcon={<Icon name="refresh" size={14} />}
                loading={listLoading}
                onClick={() => void loadLatest()}
              >
                刷新最新
              </Button>
            </div>
          }
        />
        <div className="wb-grid-2">
          <Field label="年份" htmlFor="cb-year">
            <Select id="cb-year" value={year} onChange={(event) => changeYear(event.target.value)}>
              {years.map((item) => (
                <option key={item} value={item}>
                  {item} 年
                </option>
              ))}
            </Select>
          </Field>
          <Field label="月份" htmlFor="cb-month">
            <Select id="cb-month" value={month} onChange={(event) => changeMonth(event.target.value)}>
              {months.map((item) => (
                <option key={item} value={item}>
                  {item} 月
                </option>
              ))}
            </Select>
          </Field>
        </div>
        <p className="wb-muted">
          打开或切换年月会自动获取；无需账号。官方公开数据覆盖 2015 年以来，2015-09 起可在本页解析 XLSX，更早为旧版格式，仅供下载。
        </p>
        {listError ? (
          <Callout tone="danger" title="获取报表列表失败">
            {listError}
          </Callout>
        ) : null}
        {listLoading ? (
          <div className="wb-row">
            <Spinner />
            <span className="wb-muted">正在读取官方月报列表…</span>
          </div>
        ) : null}
        {!listLoading && !listError && reports.length === 0 ? (
          <EmptyState
            icon={<Icon name="file-spreadsheet" size={22} />}
            title="该月暂无公开报表"
            description="请调整年份或月份；新一期月报通常在次月中旬发布。"
          />
        ) : null}
        {reports.length > 0 ? (
          <DataTable
            columns={reportColumns}
            rows={reports}
            getRowKey={(row) => row.code}
            ariaLabel="中债登公开统计报表列表"
          />
        ) : null}
      </Card>

      {reports.length > 0 || selectedCode ? (
        <Card className="wb-stack">
          <SectionHeading
            title={reportTitle || '报表预览'}
            description={kind === 'T' ? '数据来源：中国债券信息网 · 中债数据 · 统计月报' : '数据来源：中国债券信息网 · 中债数据 · 专项统计'}
            actions={
              selectedCode ? (
                <div className="wb-row">
                  <Button
                    variant="secondary"
                    size="sm"
                    leadingIcon={<Icon name="download" size={14} />}
                    loading={downloadBusy === `xlsx-${selectedCode}`}
                    onClick={() => {
                      const meta = reports.find((item) => item.code === selectedCode);
                      if (meta) void downloadReport(meta.code, meta.name, 'xlsx');
                    }}
                  >
                    下载 Excel
                  </Button>
                  <Button
                    variant="secondary"
                    size="sm"
                    leadingIcon={<Icon name="download" size={14} />}
                    loading={downloadBusy === `pdf-${selectedCode}`}
                    onClick={() => {
                      const meta = reports.find((item) => item.code === selectedCode);
                      if (meta) void downloadReport(meta.code, meta.name, 'pdf');
                    }}
                  >
                    下载 PDF
                  </Button>
                </div>
              ) : null
            }
          />
          {downloadError ? (
            <Callout tone="danger" title="下载失败">
              {downloadError}
            </Callout>
          ) : null}
          {reportError ? (
            <Callout tone="danger" title="报表读取失败">
              {reportError}
            </Callout>
          ) : null}
          {reportNote ? <Callout tone="warning" title="格式提示">{reportNote}</Callout> : null}
          {reportLoading ? (
            <div className="wb-row">
              <Spinner />
              <span className="wb-muted">正在下载并解析 XLSX 原表…</span>
            </div>
          ) : null}
          {workbook ? (
            <WorkbookTable workbook={workbook} sheetIndex={sheetIndex} onSheetChange={setSheetIndex} />
          ) : null}
        </Card>
      ) : null}
    </div>
  );
}

/* ───────────────────────────── 中债登 · 结算日报 ───────────────────────────── */

function CbSettlementBrowser({ ctx, refreshTick }: { ctx: PluginContext; refreshTick: number }) {
  const [page, setPage] = useState(0);
  const [items, setItems] = useState<CbSettleItem[]>([]);
  const [listLoading, setListLoading] = useState(false);
  const [listError, setListError] = useState('');
  const [selectedUrl, setSelectedUrl] = useState('');
  const [detailTitle, setDetailTitle] = useState('');
  const [detailUrl, setDetailUrl] = useState('');
  const [tables, setTables] = useState<string[][][]>([]);
  const [detailLoading, setDetailLoading] = useState(false);
  const [detailError, setDetailError] = useState('');

  const loadDetail = useCallback(
    async (item: CbSettleItem, list: CbSettleItem[]) => {
      setSelectedUrl(item.url);
      setDetailTitle(item.title);
      setDetailUrl(item.url);
      setDetailLoading(true);
      setDetailError('');
      setTables([]);
      try {
        const body = await callApi(ctx, 'chinabond', 'settlement_detail', { url: item.url });
        const html = text(obj(body)?.html);
        const doc = parseHtml(html);
        const contentRoot = doc.querySelector('#hiddenContent');
        setTables(extractTablesFromDoc(doc, contentRoot));
        const heading = cleanTitle(doc.querySelector('.allDetailTitle')?.textContent ?? '');
        if (heading) setDetailTitle(heading);
      } catch (cause) {
        setDetailError(errorText(cause));
      } finally {
        setDetailLoading(false);
      }
      void list;
    },
    [ctx],
  );

  const loadPage = useCallback(
    async (targetPage: number) => {
      setListLoading(true);
      setListError('');
      try {
        const body = await callApi(ctx, 'chinabond', 'settlement_index', { page: targetPage });
        const record = obj(body);
        const html = text(record?.html);
        const url = text(record?.url, 'https://www.chinabond.com.cn/zzsj/zzsj_tjsj/tjsj_jsrb_ath/');
        const list = parseCbSettlementList(html, url);
        setItems(list);
        setPage(targetPage);
        const first = list[0];
        if (first) void loadDetail(first, list);
        else {
          setSelectedUrl('');
          setTables([]);
          setDetailTitle('');
          setDetailUrl('');
        }
      } catch (cause) {
        setListError(errorText(cause));
      } finally {
        setListLoading(false);
      }
    },
    [ctx, loadDetail],
  );

  useEffect(() => {
    void loadPage(0);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [refreshTick]);

  const columns: DataTableColumn<CbSettleItem>[] = [
    { key: 'date', header: '日期', width: '110px', render: (row) => row.date },
    { key: 'title', header: '标题', render: (row) => row.title },
    {
      key: 'action',
      header: '操作',
      width: '86px',
      render: (row) => (
        <Button
          variant={selectedUrl === row.url ? 'primary' : 'secondary'}
          size="sm"
          onClick={() => void loadDetail(row, items)}
        >
          查看
        </Button>
      ),
    },
  ];

  return (
    <div className="wb-stack">
      <Card className="wb-stack">
        <SectionHeading
          title="结算日报"
          description="全国银行间债券市场交易结算日报：当日结算概况、分券种现券结算、回购利率与柜台结算。"
          actions={
            <div className="wb-row">
              <Button variant="secondary" size="sm" disabled={page === 0 || listLoading} onClick={() => void loadPage(page - 1)}>
                上一页
              </Button>
              <Badge tone="neutral">第 {page + 1} 页</Badge>
              <Button variant="secondary" size="sm" loading={listLoading} onClick={() => void loadPage(page + 1)}>
                下一页
              </Button>
            </div>
          }
        />
        <p className="wb-muted">来源：中国债券信息网 · 中债数据 · 结算日报（公开发布，无需登录）。</p>
        {listError ? (
          <Callout tone="danger" title="获取结算日报列表失败">
            {listError}
          </Callout>
        ) : null}
        {listLoading ? (
          <div className="wb-row">
            <Spinner />
            <span className="wb-muted">正在读取结算日报列表…</span>
          </div>
        ) : null}
        {!listLoading && !listError && items.length === 0 ? (
          <EmptyState icon={<Icon name="file-text" size={22} />} title="这一页没有日报" description="请返回上一页或刷新。" />
        ) : null}
        {items.length > 0 ? (
          <DataTable columns={columns} rows={items} getRowKey={(row) => row.url} ariaLabel="中债登结算日报列表" />
        ) : null}
      </Card>

      {selectedUrl ? (
        <Card className="wb-stack">
          <SectionHeading title={detailTitle || '结算日报正文'} description="官方 HTML 正文表格逐表渲染" />
          {detailError ? (
            <Callout tone="danger" title="读取日报正文失败">
              {detailError}
            </Callout>
          ) : null}
          {detailLoading ? (
            <div className="wb-row">
              <Spinner />
              <span className="wb-muted">正在读取官方日报正文…</span>
            </div>
          ) : null}
          {!detailLoading && !detailError && tables.length === 0 ? (
            <EmptyState icon={<Icon name="file-text" size={22} />} title="该日报正文没有表格" />
          ) : null}
          {tables.map((rows, index) => (
            <div className="wb-stack wb-stack--tight" key={`settle-table-${index}`}>
              <SectionHeading title={`表 ${index + 1}`} />
              <TableGrid rows={rows} ariaLabel={`${detailTitle} 表 ${index + 1}`} />
            </div>
          ))}
          <p className="wb-muted">
            官方原文：<a href={detailUrl} target="_blank" rel="noreferrer">{detailUrl}</a>
          </p>
        </Card>
      ) : null}
    </div>
  );
}

/* ───────────────────────────── 中债登 · 研究分析 ───────────────────────────── */

const CB_RESEARCH_CATEGORIES: Array<{ value: string; label: string }> = [
  { value: 'monthly', label: '月报' },
  { value: 'quarterly', label: '季报' },
  { value: 'annual', label: '年报' },
  { value: 'reports', label: '研究报告' },
  { value: 'topics', label: '专题报告' },
];

function CbResearchBrowser({ ctx, refreshTick }: { ctx: PluginContext; refreshTick: number }) {
  const [category, setCategory] = useState('monthly');
  const [page, setPage] = useState(0);
  const [items, setItems] = useState<CbResearchItem[]>([]);
  const [listLoading, setListLoading] = useState(false);
  const [listError, setListError] = useState('');
  const [selectedUrl, setSelectedUrl] = useState('');
  const [detail, setDetail] = useState<CbResearchDetail | null>(null);
  const [detailLoading, setDetailLoading] = useState(false);
  const [detailError, setDetailError] = useState('');
  const token = useRef(0);

  const loadDetail = useCallback(
    async (item: CbResearchItem) => {
      setSelectedUrl(item.url);
      setDetail(null);
      setDetailError('');
      setDetailLoading(true);
      try {
        const body = await callApi(ctx, 'chinabond', 'research_detail', { url: item.url });
        const record = obj(body);
        const html = text(record?.html);
        const url = text(record?.url, item.url);
        setDetail(parseCbResearchDetail(html, url, item.title));
      } catch (cause) {
        setDetailError(errorText(cause));
      } finally {
        setDetailLoading(false);
      }
    },
    [ctx],
  );

  const loadIndex = useCallback(
    async (targetCategory: string, targetPage: number) => {
      const current = ++token.current;
      setCategory(targetCategory);
      setListLoading(true);
      setListError('');
      setItems([]);
      setSelectedUrl('');
      setDetail(null);
      setDetailError('');
      try {
        const body = await callApi(ctx, 'chinabond', 'research_index', { category: targetCategory, page: targetPage });
        if (current !== token.current) return;
        const record = obj(body);
        const html = text(record?.html);
        const url = text(record?.url, 'https://www.chinabond.com.cn/yjfx/');
        const list = parseCbResearchList(html, url);
        setItems(list);
        setPage(targetPage);
        const first = list[0];
        if (first) void loadDetail(first);
      } catch (cause) {
        if (current === token.current) setListError(errorText(cause));
      } finally {
        if (current === token.current) setListLoading(false);
      }
    },
    [ctx, loadDetail],
  );

  useEffect(() => {
    void loadIndex('monthly', 0);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [refreshTick]);

  const columns: DataTableColumn<CbResearchItem>[] = [
    { key: 'date', header: '日期', width: '110px', render: (row) => row.date },
    { key: 'title', header: '报告标题', render: (row) => row.title },
    {
      key: 'action',
      header: '操作',
      width: '86px',
      render: (row) => (
        <Button
          variant={selectedUrl === row.url ? 'primary' : 'secondary'}
          size="sm"
          onClick={() => void loadDetail(row)}
        >
          查看
        </Button>
      ),
    },
  ];

  return (
    <div className="wb-stack">
      <Card className="wb-stack">
        <SectionHeading
          title="研究分析"
          description="中债分析月报、季报、年报，以及研究报告和专题报告；正文与 PDF 附件均来自公开页面。"
          actions={
            <div className="wb-row">
              <Button variant="secondary" size="sm" disabled={page === 0 || listLoading} onClick={() => void loadIndex(category, page - 1)}>
                上一页
              </Button>
              <Badge tone="neutral">第 {page + 1} 页</Badge>
              <Button variant="secondary" size="sm" loading={listLoading} onClick={() => void loadIndex(category, page + 1)}>
                下一页
              </Button>
            </div>
          }
        />
        <div className="wb-grid-2">
          <Field label="报告分类" htmlFor="cb-research-category">
            <Select
              id="cb-research-category"
              value={category}
              onChange={(event) => void loadIndex(event.target.value, 0)}
            >
              {CB_RESEARCH_CATEGORIES.map((item) => (
                <option key={item.value} value={item.value}>
                  {item.label}
                </option>
              ))}
            </Select>
          </Field>
        </div>
        {listError ? (
          <Callout tone="danger" title="获取研究列表失败">
            {listError}
          </Callout>
        ) : null}
        {listLoading ? (
          <div className="wb-row">
            <Spinner />
            <span className="wb-muted">正在读取公开报告列表…</span>
          </div>
        ) : null}
        {!listLoading && !listError && items.length === 0 ? (
          <EmptyState icon={<Icon name="file-text" size={22} />} title="这一页没有报告" description="请尝试其他分类或翻页。" />
        ) : null}
        {items.length > 0 ? (
          <DataTable columns={columns} rows={items} getRowKey={(row) => row.url} ariaLabel="中债登研究分析列表" />
        ) : null}
      </Card>

      {selectedUrl ? (
        <Card className="wb-stack">
          <SectionHeading
            title={detail?.title ?? (items.find((item) => item.url === selectedUrl)?.title ?? '报告正文')}
            description="公开页面正文与附件"
          />
          {detailError ? (
            <Callout tone="danger" title="读取报告正文失败">
              {detailError}
            </Callout>
          ) : null}
          {detailLoading ? (
            <div className="wb-row">
              <Spinner />
              <span className="wb-muted">正在读取报告正文…</span>
            </div>
          ) : null}
          {detail ? (
            <>
              <Paragraphs paragraphs={detail.paragraphs} />
              {detail.tables.map((rows, index) => (
                <div className="wb-stack wb-stack--tight" key={`research-table-${index}`}>
                  <SectionHeading title={`表 ${index + 1}`} />
                  <TableGrid rows={rows} ariaLabel={`${detail.title} 表 ${index + 1}`} />
                </div>
              ))}
              <SectionHeading title="公开附件" description="点击下载到本机导出目录" />
              <AttachmentList ctx={ctx} attachments={detail.attachments} />
              <p className="wb-muted">
                官方原文：<a href={detail.url} target="_blank" rel="noreferrer">{detail.url}</a>
              </p>
            </>
          ) : null}
        </Card>
      ) : null}
    </div>
  );
}

/* ───────────────────────────── 中债登 · 成交平均久期估算（公开数据代理口径） ───────────────────────────── */

type DurationMethod = 'marketValue' | 'cashflow';

interface DurationIndexRef {
  id: string;
  name: string;
}

interface DurationCategorySpec {
  category: string;
  indices: DurationIndexRef[];
}

/**
 * 中债指数公开每日久期的白名单映射（与 Rust 内核 CHINABOND_INDEX_DURATION_ALLOWLIST 一致）。
 * 未列出的结算类别（中央银行票据、政府支持机构债、非银行金融机构债券、信贷资产支持证券、其他）
 * 没有公开代理指数，表格中保留并标注“未覆盖”，不纳入加权。
 */
const DURATION_CATEGORY_SPECS: DurationCategorySpec[] = [
  { category: '国债', indices: [{ id: '2c9081e50e8767dc010e879acb220021', name: '中债-国债总指数' }] },
  { category: '地方政府债', indices: [{ id: '8a8b2ca0447ffe14014486b77f2a0002', name: '中债-地方政府债指数' }] },
  { category: '中央银行票据', indices: [] },
  {
    category: '政策性银行债',
    indices: [
      { id: '2c908188111fac07011125068f91044d', name: '中债-国开行债券总指数' },
      { id: '8a8b2ca0540790160154091b513d370e', name: '中债-农发行债券总指数' },
      { id: '8a8b2ca054ef4e4e0154f0c515eb0002', name: '中债-进出口行债券总指数' },
    ],
  },
  { category: '政府支持机构债', indices: [] },
  { category: '商业银行债券', indices: [{ id: '2c9081e918ad26f401195c3a76a7210f', name: '中债-商业银行债券指数' }] },
  { category: '非银行金融机构债券', indices: [] },
  { category: '企业债券', indices: [{ id: '2c90818811d3f4fa01123837e6b30d4a', name: '中债-企业债总指数' }] },
  { category: '信贷资产支持证券', indices: [] },
  { category: '其他', indices: [] },
];

const DURATION_INDEX_REFS: DurationIndexRef[] = DURATION_CATEGORY_SPECS.flatMap((spec) => spec.indices);
const DURATION_METHOD_LABELS: Record<DurationMethod, string> = {
  marketValue: '平均市值法',
  cashflow: '平均现金流法',
};

interface DurationIndexPoint {
  marketValueDuration: number;
  cashflowDuration: number;
  marketValue: number;
}

type DurationIndexSeries = Map<string, DurationIndexPoint>;

interface DurationSettlementCategory {
  category: string;
  count: number;
  amount: number;
}

interface DurationSettlementSnapshot {
  date: string;
  categories: DurationSettlementCategory[];
  totalCount: number;
  totalAmount: number;
}

interface DurationRow {
  category: string;
  count: number;
  amount: number;
  indexName: string;
  indexDate: string;
  marketValueDuration: number | null;
  cashflowDuration: number | null;
  included: boolean;
  contributionMarket: number | null;
  contributionCashflow: number | null;
  note: string;
}

interface DurationDayResult {
  date: string;
  totalCount: number;
  totalAmount: number;
  includedAmount: number;
  coverage: number;
  marketValueDuration: number | null;
  cashflowDuration: number | null;
  rows: DurationRow[];
  includedRows: number;
  excludedRows: number;
}

/** 会话级缓存：指数日序列与日报表2 快照按成功结果缓存，失败不缓存（重试会重新拉取）。 */
const durationIndexCache = new Map<string, DurationIndexSeries>();
const durationSettlementCache = new Map<string, DurationSettlementSnapshot>();

function durationDayKey(stamp: string): string | null {
  const numeric = Number(stamp);
  if (!Number.isFinite(numeric)) return null;
  const date = new Date(numeric + 8 * 60 * 60 * 1000);
  if (Number.isNaN(date.getTime())) return null;
  const iso = date.toISOString();
  return iso.length >= 10 ? iso.slice(0, 10) : null;
}

function parseDurationIndexSeries(value: unknown): DurationIndexSeries {
  const record = obj(value);
  const data = obj(record?.data) ?? record;
  if (!data) throw new Error('中债指数接口返回格式异常');
  const mvDuration = obj(data['PJSZFJQ_00']);
  const cfDuration = obj(data['PJXJLFJQ_00']);
  const marketValue = obj(data['ZSZSZ_00']);
  if (!mvDuration || !cfDuration || !marketValue) {
    throw new Error('中债指数接口缺少 PJSZFJQ_00 / PJXJLFJQ_00 / ZSZSZ_00 字段');
  }
  const series: DurationIndexSeries = new Map();
  for (const [stamp, raw] of Object.entries(mvDuration)) {
    const day = durationDayKey(stamp);
    if (!day) continue;
    const first = typeof raw === 'number' ? raw : Number(raw);
    const second = Number(cfDuration[stamp]);
    const size = Number(marketValue[stamp]);
    if (!(first > 0) || !(second > 0) || !(size > 0)) continue;
    series.set(day, { marketValueDuration: first, cashflowDuration: second, marketValue: size });
  }
  if (series.size === 0) throw new Error('中债指数接口没有可用的久期序列');
  return series;
}

function pickDurationPoint(series: DurationIndexSeries, date: string): { day: string; point: DurationIndexPoint } | null {
  let best = '';
  for (const day of series.keys()) {
    if (day <= date && day > best) best = day;
  }
  if (!best) return null;
  const point = series.get(best);
  return point ? { day: best, point } : null;
}

function parseDurationSettlement(html: string, date: string): DurationSettlementSnapshot {
  const doc = parseHtml(html);
  const root = doc.querySelector('#hiddenContent') ?? doc;
  let inTable = false;
  const categories: DurationSettlementCategory[] = [];
  let totalCount = Number.NaN;
  let totalAmount = Number.NaN;
  for (const rowNode of Array.from(root.querySelectorAll('tr'))) {
    const cells = Array.from(rowNode.querySelectorAll('th,td'))
      .map((cell) => (cell.textContent ?? '').replace(/\s+/g, ' ').trim())
      .filter((cell) => cell !== '');
    if (cells.length === 0) continue;
    const first = cells[0] ?? '';
    if (!inTable) {
      if (/^表\s*2/.test(first) && first.includes('现券结算')) inTable = true;
      continue;
    }
    if (/^表\s*\d/.test(first)) break;
    if (cells.length < 3) continue;
    const count = Number((cells[1] ?? '').replace(/[,，\s]/g, ''));
    const amount = Number((cells[2] ?? '').replace(/[,，\s]/g, ''));
    if (!Number.isFinite(count) || !Number.isFinite(amount)) continue;
    if (first === '总计' || first === '合计') {
      totalCount = count;
      totalAmount = amount;
      break;
    }
    categories.push({ category: first, count, amount });
  }
  if (!inTable || categories.length === 0) {
    throw new Error('结算日报正文未找到“表2：当日银行间债券市场各券种现券结算情况”');
  }
  if (!Number.isFinite(totalCount)) totalCount = categories.reduce((sum, item) => sum + item.count, 0);
  if (!Number.isFinite(totalAmount)) totalAmount = categories.reduce((sum, item) => sum + item.amount, 0);
  if (!(totalAmount > 0)) throw new Error('结算日报表2的现券结算面额合计无效');
  return { date, categories, totalCount, totalAmount };
}

function computeDurationDay(
  snapshot: DurationSettlementSnapshot,
  seriesById: Map<string, DurationIndexSeries>,
): DurationDayResult {
  const rows: DurationRow[] = [];
  for (const item of snapshot.categories) {
    const spec = DURATION_CATEGORY_SPECS.find((entry) => entry.category === item.category);
    if (!spec || spec.indices.length === 0) {
      rows.push({
        category: item.category,
        count: item.count,
        amount: item.amount,
        indexName: '—',
        indexDate: '—',
        marketValueDuration: null,
        cashflowDuration: null,
        included: false,
        contributionMarket: null,
        contributionCashflow: null,
        note: '未覆盖：暂无公开代理指数，不纳入加权',
      });
      continue;
    }
    const parts: Array<{ name: string; day: string; point: DurationIndexPoint }> = [];
    const missing: string[] = [];
    for (const ref of spec.indices) {
      const series = seriesById.get(ref.id);
      const picked = series ? pickDurationPoint(series, snapshot.date) : null;
      if (!picked) {
        missing.push(ref.name);
        continue;
      }
      parts.push({ name: ref.name, day: picked.day, point: picked.point });
    }
    const indexName = spec.indices.map((ref) => ref.name).join(' / ');
    const totalMarketValue = parts.reduce((sum, part) => sum + part.point.marketValue, 0);
    if (parts.length === 0 || !(totalMarketValue > 0)) {
      rows.push({
        category: item.category,
        count: item.count,
        amount: item.amount,
        indexName,
        indexDate: '—',
        marketValueDuration: null,
        cashflowDuration: null,
        included: false,
        contributionMarket: null,
        contributionCashflow: null,
        note: '未覆盖：代理指数缺少不晚于结算日的公开数值',
      });
      continue;
    }
    const marketValueDuration =
      parts.reduce((sum, part) => sum + part.point.marketValueDuration * part.point.marketValue, 0) / totalMarketValue;
    const cashflowDuration =
      parts.reduce((sum, part) => sum + part.point.cashflowDuration * part.point.marketValue, 0) / totalMarketValue;
    const indexDate = Array.from(new Set(parts.map((part) => part.day)))
      .sort()
      .join(' / ');
    const notes: string[] = [];
    notes.push(
      parts.length > 1
        ? '代理久期按国开 / 农发 / 进出口三家指数上日总市值（ZSZSZ）加权'
        : '直接采用该指数当日久期',
    );
    if (missing.length > 0) notes.push(`缺少：${missing.join('、')}`);
    if (!(item.amount > 0)) notes.push('结算面额为 0，不纳入加权');
    rows.push({
      category: item.category,
      count: item.count,
      amount: item.amount,
      indexName,
      indexDate,
      marketValueDuration,
      cashflowDuration,
      included: item.amount > 0,
      contributionMarket: null,
      contributionCashflow: null,
      note: notes.join('；'),
    });
  }
  const included = rows.filter((row) => row.included);
  const includedAmount = included.reduce((sum, row) => sum + row.amount, 0);
  const marketValueDuration =
    includedAmount > 0
      ? included.reduce((sum, row) => sum + (row.marketValueDuration ?? 0) * row.amount, 0) / includedAmount
      : null;
  const cashflowDuration =
    includedAmount > 0
      ? included.reduce((sum, row) => sum + (row.cashflowDuration ?? 0) * row.amount, 0) / includedAmount
      : null;
  for (const row of included) {
    row.contributionMarket =
      marketValueDuration !== null && row.marketValueDuration !== null
        ? (row.marketValueDuration * row.amount) / includedAmount
        : null;
    row.contributionCashflow =
      cashflowDuration !== null && row.cashflowDuration !== null
        ? (row.cashflowDuration * row.amount) / includedAmount
        : null;
  }
  return {
    date: snapshot.date,
    totalCount: snapshot.totalCount,
    totalAmount: snapshot.totalAmount,
    includedAmount,
    coverage: snapshot.totalAmount > 0 ? (includedAmount / snapshot.totalAmount) * 100 : 0,
    marketValueDuration,
    cashflowDuration,
    rows,
    includedRows: included.length,
    excludedRows: rows.length - included.length,
  };
}

async function mapWithConcurrency<T>(items: T[], limit: number, worker: (item: T) => Promise<void>): Promise<void> {
  let cursor = 0;
  const runners = Array.from({ length: Math.min(Math.max(1, limit), items.length) }, async () => {
    while (cursor < items.length) {
      const item = items[cursor];
      cursor += 1;
      if (item !== undefined) await worker(item);
    }
  });
  await Promise.all(runners);
}

function durationOf(day: DurationDayResult, method: DurationMethod): number | null {
  return method === 'marketValue' ? day.marketValueDuration : day.cashflowDuration;
}

function rowDurationOf(row: DurationRow, method: DurationMethod): number | null {
  return method === 'marketValue' ? row.marketValueDuration : row.cashflowDuration;
}

function rowContributionOf(row: DurationRow, method: DurationMethod): number | null {
  return method === 'marketValue' ? row.contributionMarket : row.contributionCashflow;
}

function formatOptional(value: number | null, digits = 4): string {
  return value === null ? '—' : value.toFixed(digits);
}

function csvCellText(value: string): string {
  return /[",\r\n]/.test(value) ? `"${value.replace(/"/g, '""')}"` : value;
}

function buildDurationCsv(day: DurationDayResult, method: DurationMethod): string {
  const header = ['日期', '类别', '只数', '面额(亿元)', '指数名称', '指数日期', '久期(年)', '贡献(年)', '是否纳入', '备注'];
  const lines = [header.map(csvCellText).join(',')];
  for (const row of day.rows) {
    const contribution = row.included ? rowContributionOf(row, method) : null;
    lines.push(
      [
        day.date,
        row.category,
        String(row.count),
        row.amount.toFixed(2),
        row.indexName,
        row.indexDate,
        formatOptional(rowDurationOf(row, method)),
        contribution === null ? '' : contribution.toFixed(4),
        row.included ? '纳入' : '未纳入',
        row.note,
      ]
        .map(csvCellText)
        .join(','),
    );
  }
  // 带 UTF-8 BOM，便于 Windows 版 Excel 直接识别中文。
  return `\ufeff${lines.join('\r\n')}\r\n`;
}

function CbDurationEstimate({ ctx, refreshTick }: { ctx: PluginContext; refreshTick: number }) {
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState('');
  const [progress, setProgress] = useState('');
  const [days, setDays] = useState<DurationDayResult[]>([]);
  const [method, setMethod] = useState<DurationMethod>('marketValue');
  const [range, setRange] = useState<'1' | '5'>('1');
  const [selectedDate, setSelectedDate] = useState('');
  const [exporting, setExporting] = useState(false);
  const [exportError, setExportError] = useState('');
  const [exportPath, setExportPath] = useState('');
  const runToken = useRef(0);

  const load = useCallback(async () => {
    const token = ++runToken.current;
    setLoading(true);
    setError('');
    setProgress('正在读取结算日报列表…');
    try {
      const indexBody = await callApi(ctx, 'chinabond', 'settlement_index', { page: 0 });
      if (token !== runToken.current) return;
      const indexRecord = obj(indexBody);
      const listUrl = text(indexRecord?.url, 'https://www.chinabond.com.cn/zzsj/zzsj_tjsj/tjsj_jsrb_ath/');
      const items = parseCbSettlementList(text(indexRecord?.html), listUrl)
        .filter((item, index, all) => all.findIndex((other) => other.date === item.date) === index)
        .sort((a, b) => (a.date < b.date ? 1 : a.date > b.date ? -1 : 0))
        .slice(0, 6);
      if (items.length === 0) throw new Error('结算日报列表为空，暂时无法估算');

      let done = 0;
      setProgress(`正在读取中债指数公开久期（0/${DURATION_INDEX_REFS.length}）…`);
      await mapWithConcurrency(DURATION_INDEX_REFS, 2, async (ref) => {
        if (!durationIndexCache.has(ref.id)) {
          const body = await callApi(ctx, 'chinabond', 'index_duration', { indexId: ref.id });
          durationIndexCache.set(ref.id, parseDurationIndexSeries(body));
        }
        done += 1;
        if (token === runToken.current) {
          setProgress(`正在读取中债指数公开久期（${done}/${DURATION_INDEX_REFS.length}）…`);
        }
      });
      if (token !== runToken.current) return;

      const seriesById = new Map<string, DurationIndexSeries>();
      for (const ref of DURATION_INDEX_REFS) {
        const series = durationIndexCache.get(ref.id);
        if (series) seriesById.set(ref.id, series);
      }

      const snapshots: DurationSettlementSnapshot[] = [];
      for (let index = 0; index < items.length; index += 1) {
        const item = items[index];
        if (!item) continue;
        let snapshot = durationSettlementCache.get(item.url);
        if (!snapshot) {
          if (token === runToken.current) {
            setProgress(`正在读取结算日报明细（${index + 1}/${items.length}）…`);
          }
          const body = await callApi(ctx, 'chinabond', 'settlement_detail', { url: item.url });
          snapshot = parseDurationSettlement(text(obj(body)?.html), item.date);
          durationSettlementCache.set(item.url, snapshot);
        }
        snapshots.push(snapshot);
        if (token !== runToken.current) return;
      }

      const results = snapshots.map((snapshot) => computeDurationDay(snapshot, seriesById));
      if (token !== runToken.current) return;
      setDays(results);
      setSelectedDate((previous) => (results.some((day) => day.date === previous) ? previous : results[0]?.date ?? ''));
    } catch (cause) {
      if (token === runToken.current) setError(errorText(cause));
    } finally {
      if (token === runToken.current) {
        setLoading(false);
        setProgress('');
      }
    }
  }, [ctx]);

  useEffect(() => {
    void load();
  }, [load, refreshTick]);

  useEffect(
    () => () => {
      runToken.current += 1;
    },
    [],
  );

  const viewDay = days.find((day) => day.date === selectedDate) ?? days[0];
  const latestDate = days[0]?.date ?? '';
  const historyDays = days.slice(0, 5);

  const exportCsv = async () => {
    if (!viewDay) return;
    setExporting(true);
    setExportError('');
    try {
      const result = await ctx.export.save({
        filename: `中债登-成交平均久期估算-${viewDay.date}-${DURATION_METHOD_LABELS[method]}.csv`,
        format: 'csv',
        content: buildDurationCsv(viewDay, method),
      });
      setExportPath(result.path);
      ctx.notifications.toast({ title: '估算明细已导出', description: result.path, tone: 'success' });
    } catch (cause) {
      setExportError(errorText(cause));
    } finally {
      setExporting(false);
    }
  };

  const rowColumns: DataTableColumn<DurationRow>[] = [
    { key: 'category', header: '类别', width: '128px', render: (row) => row.category },
    { key: 'count', header: '只数', width: '72px', align: 'right', render: (row) => row.count.toLocaleString('zh-CN') },
    {
      key: 'amount',
      header: '结算面额（亿元）',
      width: '124px',
      align: 'right',
      render: (row) => row.amount.toFixed(2),
    },
    { key: 'index', header: '代理指数', render: (row) => row.indexName },
    { key: 'indexDate', header: '指数日期', width: '112px', render: (row) => row.indexDate },
    {
      key: 'duration',
      header: '久期（年）',
      width: '96px',
      align: 'right',
      render: (row) => formatOptional(rowDurationOf(row, method)),
    },
    {
      key: 'contribution',
      header: '久期贡献（年）',
      width: '116px',
      align: 'right',
      render: (row) => (row.included ? formatOptional(rowContributionOf(row, method)) : '—'),
    },
    {
      key: 'status',
      header: '状态与备注',
      render: (row) => (
        <span className="wb-row">
          <Badge tone={row.included ? 'success' : 'neutral'}>{row.included ? '纳入' : '未覆盖'}</Badge>
          <span className="wb-muted">{row.note}</span>
        </span>
      ),
    },
  ];

  const historyColumns: DataTableColumn<DurationDayResult>[] = [
    { key: 'date', header: '结算日期', width: '112px', render: (day) => day.date },
    {
      key: 'duration',
      header: `估算加权久期（年 · ${DURATION_METHOD_LABELS[method]}）`,
      align: 'right',
      render: (day) => formatOptional(durationOf(day, method)),
    },
    {
      key: 'change',
      header: '较前一交易日（年）',
      align: 'right',
      render: (day, index) => {
        const current = durationOf(day, method);
        // 多取第 6 个交易日，让 5 日窗口里最早一天也能算出“较前一交易日变化”。
        const previousDay = days[index + 1];
        const previous = previousDay ? durationOf(previousDay, method) : null;
        if (current === null || previous === null) return '—';
        const delta = current - previous;
        return `${delta >= 0 ? '+' : '-'}${Math.abs(delta).toFixed(4)}`;
      },
    },
    { key: 'coverage', header: '覆盖率', align: 'right', render: (day) => `${day.coverage.toFixed(2)}%` },
    { key: 'included', header: '纳入面额（亿元）', align: 'right', render: (day) => day.includedAmount.toFixed(2) },
    { key: 'total', header: '全部面额（亿元）', align: 'right', render: (day) => day.totalAmount.toFixed(2) },
    {
      key: 'action',
      header: '操作',
      width: '86px',
      render: (day) => (
        <Button
          variant={viewDay?.date === day.date ? 'primary' : 'secondary'}
          size="sm"
          onClick={() => setSelectedDate(day.date)}
        >
          {viewDay?.date === day.date ? '当前' : '查看'}
        </Button>
      ),
    },
  ];

  return (
    <div className="wb-stack" data-testid="cb-duration-module">
      <Card className="wb-stack">
        <SectionHeading
          title="成交平均久期估算（公开数据代理口径）"
          description="中债指数公开每日久期 × 结算日报分券种现券结算面额；结果为估算，不是逐笔成交久期。"
          actions={
            <Badge tone="warning" dot>
              估算 · 代理指标
            </Badge>
          }
        />
        <Callout tone="info" title="估算口径与限制（先读）">
          结算日报只公布分券种现券结算只数与面额，不含久期。本模块以中债指数公开的每日久期（平均市值法 / 平均现金流法，可在下方切换）作为类别代理久期，以结算日报“表2：当日银行间债券市场各券种现券结算情况”的结算面额为权重做加权平均。仅纳入已映射且面额大于 0
          的类别；未映射类别保留在表中并标注“未覆盖”，不计入加权与覆盖率分子。政策性银行债按国开 / 农发 / 进出口三家指数上日总市值（ZSZSZ）加权合并。指数日期取不晚于结算日的最近一个指数交易日。结果为公开数据估算，不代表逐笔成交久期或全市场精确值，不构成投资建议。
        </Callout>
        <div className="wb-row wb-row--between">
          <SegmentedControl
            value={method}
            onChange={(value) => setMethod(value as DurationMethod)}
            ariaLabel="久期口径"
            options={[
              { value: 'marketValue', label: '平均市值法久期' },
              { value: 'cashflow', label: '平均现金流法久期' },
            ]}
          />
          <SegmentedControl
            value={range}
            onChange={(value) => setRange(value as '1' | '5')}
            ariaLabel="历史区间"
            options={[
              { value: '1', label: '最近 1 日' },
              { value: '5', label: '最近 5 个交易日' },
            ]}
          />
        </div>
        {loading ? (
          <div className="wb-row">
            <Spinner />
            <span className="wb-muted">{progress || '正在读取公开数据…'}</span>
          </div>
        ) : null}
        {error ? (
          <Callout tone="danger" title="读取成交久期估算数据失败">
            <div className="wb-stack wb-stack--tight">
              <span>{error}</span>
              <div>
                <Button variant="secondary" size="sm" onClick={() => void load()}>
                  重试
                </Button>
              </div>
            </div>
          </Callout>
        ) : null}
        {!loading && !error && days.length === 0 ? (
          <EmptyState icon={<Icon name="file-text" size={22} />} title="暂无估算结果" description="请点击重试重新读取公开数据。" />
        ) : null}
      </Card>

      {viewDay ? (
        <>
          <Card className="wb-stack">
            <SectionHeading
              title={`估算概览 · 结算日 ${viewDay.date}`}
              description={`口径：${DURATION_METHOD_LABELS[method]}久期；权重：当日现券结算面额；纳入 ${viewDay.includedRows} 类 · 未覆盖 ${viewDay.excludedRows} 类。`}
              actions={
                <div className="wb-row">
                  {selectedDate !== latestDate ? (
                    <Button variant="secondary" size="sm" onClick={() => setSelectedDate(latestDate)}>
                      回到最新
                    </Button>
                  ) : null}
                  <Button variant="secondary" size="sm" loading={loading} onClick={() => void load()}>
                    刷新数据
                  </Button>
                </div>
              }
            />
            <div className="wb-grid-2">
              <Card variant="flat" className="wb-stack wb-stack--tight">
                <span className="wb-muted">估算加权平均久期（{DURATION_METHOD_LABELS[method]}，年）</span>
                <strong className="wb-mono" data-testid="cb-duration-kpi-weighted">
                  {formatOptional(durationOf(viewDay, method))} 年
                </strong>
                <span className="wb-muted">
                  另一口径：{DURATION_METHOD_LABELS[method === 'marketValue' ? 'cashflow' : 'marketValue']}{' '}
                  {formatOptional(durationOf(viewDay, method === 'marketValue' ? 'cashflow' : 'marketValue'))} 年
                </span>
              </Card>
              <Card variant="flat" className="wb-stack wb-stack--tight">
                <span className="wb-muted">纳入加权的现券结算面额（亿元）</span>
                <strong className="wb-mono" data-testid="cb-duration-kpi-covered">
                  {viewDay.includedAmount.toFixed(2)} 亿元
                </strong>
                <span className="wb-muted">已映射且面额 &gt; 0 的类别合计</span>
              </Card>
              <Card variant="flat" className="wb-stack wb-stack--tight">
                <span className="wb-muted">覆盖率（纳入面额 ÷ 全部现券结算面额）</span>
                <strong className="wb-mono" data-testid="cb-duration-kpi-coverage">
                  {viewDay.coverage.toFixed(2)}%
                </strong>
                <span className="wb-muted">未覆盖类别不计入分子</span>
              </Card>
              <Card variant="flat" className="wb-stack wb-stack--tight">
                <span className="wb-muted">全部现券结算面额（亿元）</span>
                <strong className="wb-mono" data-testid="cb-duration-kpi-total">
                  {viewDay.totalAmount.toFixed(2)} 亿元
                </strong>
                <span className="wb-muted">结算日报表2“总计”行，共 {viewDay.totalCount.toLocaleString('zh-CN')} 只</span>
              </Card>
            </div>
            <p className="wb-muted">
              {viewDay.date === latestDate ? '当前显示最新结算日。' : `当前查看历史结算日 ${viewDay.date}（最新为 ${latestDate}）。`}
              指数日期列展示实际采用的指数交易日；若指数当日值未发布，会取不晚于结算日的最近值并在该列体现。政策性银行债合并权重取指数官方字段 ZSZSZ（指数上日总市值，亿元）。
            </p>
          </Card>

          <Card className="wb-stack">
            <SectionHeading
              title="分券种估算明细"
              description={`结算日 ${viewDay.date} · ${DURATION_METHOD_LABELS[method]} · 未覆盖类别保留展示但不参与加权`}
            />
            <DataTable
              columns={rowColumns}
              rows={viewDay.rows}
              getRowKey={(row) => row.category}
              ariaLabel="分券种成交平均久期估算明细"
            />
            <div className="wb-row">
              <Button
                variant="secondary"
                size="sm"
                leadingIcon={<Icon name="download" size={14} />}
                loading={exporting}
                onClick={() => void exportCsv()}
                data-testid="cb-duration-export"
              >
                导出估算明细 CSV
              </Button>
              <span className="wb-muted">
                文件名含日期与口径（中债登-成交平均久期估算-{viewDay.date}-{DURATION_METHOD_LABELS[method]}.csv），保存到本机导出目录。
              </span>
            </div>
            {exportError ? (
              <Callout tone="danger" title="导出估算明细失败">
                {exportError}
              </Callout>
            ) : null}
            {exportPath ? <p className="wb-muted">已导出：{exportPath}</p> : null}
            <p className="wb-muted">
              数据来源：中国债券信息网 · 中债数据 · 结算日报（公开页面）；中国债券信息网 · 中债指数公开每日久期 / 总市值指标（yield.chinabond.com.cn，免登录）。估值与指数口径以中债官方说明为准。
            </p>
          </Card>

          {range === '5' ? (
            <Card className="wb-stack">
              <SectionHeading
                title="最近 5 个交易日估算历史"
                description={`${DURATION_METHOD_LABELS[method]}口径；逐日现券结算面额加权；较前一交易日变化按相邻结算日估算久期之差计算。点击“查看”切换上方明细。`}
              />
              <DataTable
                columns={historyColumns}
                rows={historyDays}
                getRowKey={(day) => day.date}
                ariaLabel="最近5个交易日成交平均久期估算历史"
                onRowClick={(day) => setSelectedDate(day.date)}
              />
              {historyDays.length < 5 ? (
                <p className="wb-muted">当前结算日报列表只取到 {historyDays.length} 个交易日，少于 5 日。</p>
              ) : null}
            </Card>
          ) : null}
        </>
      ) : null}
    </div>
  );
}

/* ───────────────────────────── 中国债券信息网面板 ───────────────────────────── */

function ChinaBondPanel({
  ctx,
  section,
  onSectionChange,
  refreshTick,
}: {
  ctx: PluginContext;
  section: string;
  onSectionChange: (value: string) => void;
  refreshTick: number;
}) {
  return (
    <div className="wb-stack">
      <Card className="wb-stack">
        <SectionHeading
          title="中央结算公司 · 中国债券信息网"
          description="公共栏目：中债数据统计月报 / 专项统计 / 结算日报 / 成交久期估算，以及研究分析公开报告。"
          actions={<Badge tone="success" dot>免登录官方公开源</Badge>}
        />
        <SegmentedControl
          value={section}
          onChange={onSectionChange}
          ariaLabel="中债登数据栏目"
          fullWidth
          options={[
            { value: 'monthly', label: '统计月报' },
            { value: 'special', label: '专项统计' },
            { value: 'settlement', label: '结算日报' },
            { value: 'duration', label: '成交久期估算' },
            { value: 'research', label: '研究分析' },
          ]}
        />
      </Card>
      {section === 'monthly' ? <CbMonthlyBrowser key="T" ctx={ctx} kind="T" refreshTick={refreshTick} /> : null}
      {section === 'special' ? <CbMonthlyBrowser key="Z" ctx={ctx} kind="Z" refreshTick={refreshTick} /> : null}
      {section === 'settlement' ? <CbSettlementBrowser ctx={ctx} refreshTick={refreshTick} /> : null}
      {section === 'duration' ? <CbDurationEstimate ctx={ctx} refreshTick={refreshTick} /> : null}
      {section === 'research' ? <CbResearchBrowser ctx={ctx} refreshTick={refreshTick} /> : null}
    </div>
  );
}

/* ───────────────────────────── 上海清算所 · 每日业务统计 ───────────────────────────── */

const SHCH_DAILY_FIELDS: Array<{ key: string; label: string }> = [
  { key: 'zqxqqsme', label: '集中清算 · 债券 · 现券' },
  { key: 'zqhgqsme', label: '集中清算 · 债券 · 回购' },
  { key: 'zqfxqsme', label: '集中清算 · 债券 · 分销' },
  { key: 'zqjdqsme', label: '集中清算 · 债券 · 借贷' },
  { key: 'zqxjme', label: '集中清算 · 债券 · 小计' },
  { key: 'whjqqsme', label: '集中清算 · 外汇 · 即期' },
  { key: 'whyspqsme', label: '集中清算 · 外汇 · 衍生品' },
  { key: 'whwbhgqsme', label: '集中清算 · 外汇 · 外币回购' },
  { key: 'whxjme', label: '集中清算 · 外汇 · 小计' },
  { key: 'llyspqsme', label: '集中清算 · 利率 · 衍生品' },
  { key: 'llyspxjme', label: '集中清算 · 利率 · 小计' },
  { key: 'dzspxhqsme', label: '集中清算 · 大宗商品 · 现货' },
  { key: 'dzspyspqsme', label: '集中清算 · 大宗商品 · 衍生品' },
  { key: 'dzspxjme', label: '集中清算 · 大宗商品 · 小计' },
  { key: 'xyhyqsme', label: '集中清算 · 信用 · 合约类' },
  { key: 'xypzqsme', label: '集中清算 · 信用 · 凭证类' },
  { key: 'xyxjqsme', label: '集中清算 · 信用 · 小计' },
  { key: 'qsgmhj', label: '集中清算 · 清算规模合计' },
  { key: 'zqfxdjme', label: '登记托管 · 债券 · 发行登记' },
  { key: 'zqqmtgme', label: '登记托管 · 债券 · 期末托管' },
  { key: 'pzcsdjme', label: '登记托管 · 凭证 · 创设登记' },
  { key: 'pzqmtgme', label: '登记托管 · 凭证 · 期末托管' },
];

interface DailyRow {
  key: string;
  label: string;
  today: string;
  month: string;
  year: string;
}

function buildDailyRows(value: unknown): { rows: DailyRow[]; date: string } {
  const body = obj(value);
  const data = obj(body?.data);
  const rows: DailyRow[] = SHCH_DAILY_FIELDS.map((field) => {
    const item = obj(data?.[field.key]);
    return {
      key: field.key,
      label: field.label,
      today: text(item?.['01']),
      month: text(item?.['02']),
      year: text(item?.['03']),
    };
  }).filter((row) => row.today !== '' || row.month !== '' || row.year !== '');
  const extra = Object.keys(data ?? {})
    .filter((key) => key !== 'dzspqsxys' && !SHCH_DAILY_FIELDS.some((field) => field.key === key))
    .map((key) => {
      const item = obj(data?.[key]);
      return {
        key,
        label: key,
        today: text(item?.['01']),
        month: text(item?.['02']),
        year: text(item?.['03']),
      };
    });
  return { rows: [...rows, ...extra], date: text(body?.dateStr) };
}

function ShchDailyBrowser({ ctx, refreshTick }: { ctx: PluginContext; refreshTick: number }) {
  const [date, setDate] = useState('');
  const [maxDate, setMaxDate] = useState('');
  const [rows, setRows] = useState<DailyRow[]>([]);
  const [reportDate, setReportDate] = useState('');
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState('');
  const token = useRef(0);

  const loadByDate = useCallback(
    async (targetDate: string) => {
      const current = ++token.current;
      setLoading(true);
      setError('');
      try {
        const body = await callApi(ctx, 'shch', 'daily_report', { date: targetDate });
        if (current !== token.current) return;
        const record = obj(body);
        if (record?.success === false) {
          setRows([]);
          setReportDate('');
          setError('该日期暂无每日业务统计（请选择最近的工作日）。');
          return;
        }
        const parsed = buildDailyRows(body);
        setRows(parsed.rows);
        setReportDate(parsed.date || targetDate);
        setDate(targetDate);
      } catch (cause) {
        if (current === token.current) {
          setRows([]);
          setError(errorText(cause));
        }
      } finally {
        if (current === token.current) setLoading(false);
      }
    },
    [ctx],
  );

  const loadLatest = useCallback(async () => {
    const current = ++token.current;
    setLoading(true);
    setError('');
    try {
      const body = await callApi(ctx, 'shch', 'daily_max');
      if (current !== token.current) return;
      const latest = text(obj(body)?.date);
      if (!latest) throw new Error('未能读取最新业务统计日期');
      setMaxDate(latest);
      setDate(latest);
      const report = await callApi(ctx, 'shch', 'daily_report', { date: latest });
      if (current !== token.current) return;
      const parsed = buildDailyRows(report);
      setRows(parsed.rows);
      setReportDate(parsed.date || latest);
    } catch (cause) {
      if (current === token.current) setError(errorText(cause));
    } finally {
      if (current === token.current) setLoading(false);
    }
  }, [ctx]);

  useEffect(() => {
    void loadLatest();
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [refreshTick]);

  const columns: DataTableColumn<DailyRow>[] = [
    { key: 'label', header: '业务项目', render: (row) => row.label },
    { key: 'today', header: '本日', align: 'right', render: (row) => formatCell(row.today) },
    { key: 'month', header: '本月累计', align: 'right', render: (row) => formatCell(row.month) },
    { key: 'year', header: '本年累计', align: 'right', render: (row) => formatCell(row.year) },
  ];

  return (
    <div className="wb-stack">
      <Card className="wb-stack">
        <SectionHeading
          title="每日业务统计"
          description="上海清算所每日业务统计：集中清算（债券、外汇、利率、大宗商品、信用）与登记托管（债券、凭证）业务量。"
          actions={
            <div className="wb-row">
              {maxDate ? <Badge tone="success" dot>最新 {maxDate}</Badge> : null}
              <Button
                variant="secondary"
                size="sm"
                leadingIcon={<Icon name="refresh" size={14} />}
                loading={loading}
                onClick={() => void loadLatest()}
              >
                刷新最新
              </Button>
            </div>
          }
        />
        <div className="wb-grid-2">
          <Field label="查询日期" htmlFor="shch-daily-date" hint={maxDate ? `可选范围：最近 90 天；最新 ${maxDate}` : '官方接口支持最近约 90 天'}>
            <Input
              id="shch-daily-date"
              type="date"
              value={date}
              max={maxDate || undefined}
              onChange={(event) => setDate(event.target.value)}
            />
          </Field>
          <Field label="操作" htmlFor="shch-daily-load">
            <Button
              id="shch-daily-load"
              variant="primary"
              size="md"
              loading={loading}
              leadingIcon={<Icon name="search" size={14} />}
              onClick={() => {
                if (date) void loadByDate(date);
                else void loadLatest();
              }}
            >
              获取当日数据
            </Button>
          </Field>
        </div>
        <p className="wb-muted">单位：亿元（按官方页面口径）。数据来源：上海清算所 · 业务数据 · 每日业务统计 JSON 接口。</p>
        {error ? (
          <Callout tone="danger" title="获取每日业务统计失败">
            {error}
          </Callout>
        ) : null}
      </Card>

      <Card className="wb-stack">
        <SectionHeading
          title={reportDate ? `每日业务统计（${reportDate}）` : '每日业务统计'}
          description="按业务条线展示本日、本月累计与本年累计"
        />
        {loading && rows.length === 0 ? (
          <div className="wb-row">
            <Spinner />
            <span className="wb-muted">正在读取每日业务统计…</span>
          </div>
        ) : null}
        {!loading && !error && rows.length === 0 ? (
          <EmptyState icon={<Icon name="gauge" size={22} />} title="暂无业务统计" description="请选择工作日或点击刷新最新。" />
        ) : null}
        {rows.length > 0 ? (
          <DataTable
            columns={columns}
            rows={rows}
            getRowKey={(row) => row.key}
            ariaLabel={`上海清算所每日业务统计 ${reportDate}`}
          />
        ) : null}
      </Card>
    </div>
  );
}

/* ───────────────────────────── 上海清算所 · 统计月报 ───────────────────────────── */

function ShchMonthlyBrowser({ ctx, refreshTick }: { ctx: PluginContext; refreshTick: number }) {
  const [year, setYear] = useState('2026');
  const [month, setMonth] = useState('11');
  const [latest, setLatest] = useState<{ year: string; month: string } | null>(null);
  const [items, setItems] = useState<ShchMonthlyItem[]>([]);
  const [listLoading, setListLoading] = useState(false);
  const [listError, setListError] = useState('');
  const [previewTitle, setPreviewTitle] = useState('');
  const [workbook, setWorkbook] = useState<ParsedWorkbook | null>(null);
  const [sheetIndex, setSheetIndex] = useState(0);
  const [previewLoading, setPreviewLoading] = useState(false);
  const [previewError, setPreviewError] = useState('');
  const [downloadBusy, setDownloadBusy] = useState('');
  const [downloadError, setDownloadError] = useState('');
  const token = useRef(0);

  const previewXlsx = useCallback(
    async (item: ShchMonthlyItem) => {
      setPreviewTitle(item.title);
      setWorkbook(null);
      setSheetIndex(0);
      setPreviewError('');
      setPreviewLoading(true);
      try {
        const body = await callApi(ctx, 'shch', 'attachment', { url: item.downloadUrl, filename: item.fileName });
        const file = parseBinary(body);
        const parsed = await parseXlsx(file.base64);
        setWorkbook(parsed);
      } catch (cause) {
        setPreviewError(errorText(cause));
      } finally {
        setPreviewLoading(false);
      }
    },
    [ctx],
  );

  const loadMonth = useCallback(
    async (targetYear: string, targetMonth: string) => {
      const current = ++token.current;
      setListLoading(true);
      setListError('');
      setItems([]);
      setWorkbook(null);
      setPreviewTitle('');
      setPreviewError('');
      setDownloadError('');
      try {
        const body = await callApi(ctx, 'shch', 'monthly_list', { year: targetYear, month: targetMonth });
        if (current !== token.current) return;
        const list = parseShchMonthlyList(body);
        setItems(list);
        const xlsx = list.find((item) => item.kind === 'xlsx');
        if (xlsx) void previewXlsx(xlsx);
      } catch (cause) {
        if (current === token.current) setListError(errorText(cause));
      } finally {
        if (current === token.current) setListLoading(false);
      }
    },
    [ctx, previewXlsx],
  );

  const loadLatest = useCallback(async () => {
    const current = ++token.current;
    setListLoading(true);
    setListError('');
    try {
      const now = new Date();
      for (let offset = 0; offset < 6; offset += 1) {
        const target = shiftMonth(now.getFullYear(), now.getMonth() + 1, -offset);
        const y = String(target.year);
        const m = pad2(target.month);
        if (current !== token.current) return;
        const body = await callApi(ctx, 'shch', 'monthly_list', { year: y, month: m });
        if (current !== token.current) return;
        const list = parseShchMonthlyList(body);
        if (list.length > 0) {
          setLatest({ year: y, month: m });
          setYear(y);
          setMonth(m);
          setItems(list);
          setListLoading(false);
          const xlsx = list.find((item) => item.kind === 'xlsx');
          if (xlsx) void previewXlsx(xlsx);
          return;
        }
      }
      throw new Error('最近 6 个月未找到公开月度统计报表');
    } catch (cause) {
      if (current === token.current) {
        setListLoading(false);
        setListError(errorText(cause));
      }
    }
  }, [ctx, previewXlsx]);

  useEffect(() => {
    void loadLatest();
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [refreshTick]);

  const downloadItem = async (item: ShchMonthlyItem) => {
    setDownloadBusy(item.id || item.downloadUrl);
    setDownloadError('');
    try {
      const body = await callApi(ctx, 'shch', 'attachment', { url: item.downloadUrl, filename: item.fileName });
      const file = parseBinary(body);
      const filename = item.fileName || file.filename;
      const result = await ctx.export.save({
        filename,
        format: exportFormatFor(filename),
        content: file.base64,
        encoding: 'base64',
      });
      ctx.notifications.toast({ title: '报表已保存', description: result.path, tone: 'success' });
    } catch (cause) {
      setDownloadError(errorText(cause));
    } finally {
      setDownloadBusy('');
    }
  };

  const columns: DataTableColumn<ShchMonthlyItem>[] = [
    { key: 'title', header: '报表 / 附件', render: (row) => row.title },
    {
      key: 'kind',
      header: '类型',
      width: '86px',
      render: (row) => (
        <Badge tone={row.kind === 'xlsx' ? 'success' : 'neutral'}>{row.kind === 'xlsx' ? 'XLSX' : row.kind.toUpperCase()}</Badge>
      ),
    },
    { key: 'date', header: '数据月末', width: '112px', render: (row) => row.date },
    {
      key: 'actions',
      header: '操作',
      width: '180px',
      render: (row) => (
        <div className="wb-row">
          {row.kind === 'xlsx' ? (
            <Button variant="secondary" size="sm" onClick={() => void previewXlsx(row)}>
              查看
            </Button>
          ) : null}
          <Button
            variant="ghost"
            size="sm"
            leadingIcon={<Icon name="download" size={13} />}
            loading={downloadBusy === (row.id || row.downloadUrl)}
            onClick={() => void downloadItem(row)}
          >
            下载
          </Button>
        </div>
      ),
    },
  ];

  const latestYear = Number(latest?.year ?? year);
  const years = Array.from({ length: Math.max(1, latestYear - 2015 + 1) }, (_, index) => String(latestYear - index));
  if (!years.includes(year)) years.push(year);
  const months = Array.from({ length: 12 }, (_, index) => pad2(index + 1));

  return (
    <div className="wb-stack">
      <Card className="wb-stack">
        <SectionHeading
          title="统计月报"
          description="上海清算所债券业务月度统计报表：同一期含 1 份 XLSX 汇总表和表一至表五、报表项目说明等 PDF 附件。"
          actions={
            <div className="wb-row">
              {latest ? <Badge tone="success" dot>最新 {latest.year}-{latest.month}</Badge> : null}
              <Button
                variant="secondary"
                size="sm"
                leadingIcon={<Icon name="refresh" size={14} />}
                loading={listLoading}
                onClick={() => void loadLatest()}
              >
                刷新最新
              </Button>
            </div>
          }
        />
        <div className="wb-grid-2">
          <Field label="年份" htmlFor="shch-year">
            <Select
              id="shch-year"
              value={year}
              onChange={(event) => {
                setYear(event.target.value);
                void loadMonth(event.target.value, month);
              }}
            >
              {years.map((item) => (
                <option key={item} value={item}>
                  {item} 年
                </option>
              ))}
            </Select>
          </Field>
          <Field label="月份" htmlFor="shch-month">
            <Select
              id="shch-month"
              value={month}
              onChange={(event) => {
                setMonth(event.target.value);
                void loadMonth(year, event.target.value);
              }}
            >
              {months.map((item) => (
                <option key={item} value={item}>
                  {item} 月
                </option>
              ))}
            </Select>
          </Field>
        </div>
        <p className="wb-muted">
          数据来源：上海清算所 · 业务数据 · 统计月报公开接口（无需登录）。打开自动定位最近一期，月度汇总 XLSX 自动解析为多工作表表格；PDF 附件可按需下载。
        </p>
        {listError ? (
          <Callout tone="danger" title="获取统计月报列表失败">
            {listError}
          </Callout>
        ) : null}
        {downloadError ? (
          <Callout tone="danger" title="下载失败">
            {downloadError}
          </Callout>
        ) : null}
        {listLoading ? (
          <div className="wb-row">
            <Spinner />
            <span className="wb-muted">正在查找并读取最近一期统计月报…</span>
          </div>
        ) : null}
        {!listLoading && !listError && items.length === 0 ? (
          <EmptyState
            icon={<Icon name="file-spreadsheet" size={22} />}
            title="该月暂无统计月报"
            description="请调整年份或月份；上海清算所通常每月中旬发布上个月数据。"
          />
        ) : null}
        {items.length > 0 ? (
          <DataTable columns={columns} rows={items} getRowKey={(row) => row.id || row.downloadUrl} ariaLabel="上海清算所统计月报列表" />
        ) : null}
      </Card>

      {items.some((item) => item.kind === 'xlsx') ? (
        <Card className="wb-stack">
          <SectionHeading
            title={previewTitle ? `月报汇总表预览 · ${previewTitle}` : '月报汇总表预览'}
            description="XLSX 多工作表：表一 债券业务总览、表二 发行登记、表三 兑付付息、表四 期末托管、表五 主要券种投资者持有结构、报表项目说明"
          />
          {previewError ? (
            <Callout tone="danger" title="汇总表解析失败">
              {previewError}
            </Callout>
          ) : null}
          {previewLoading ? (
            <div className="wb-row">
              <Spinner />
              <span className="wb-muted">正在下载并解析 XLSX 汇总表…</span>
            </div>
          ) : null}
          {workbook ? (
            <WorkbookTable workbook={workbook} sheetIndex={sheetIndex} onSheetChange={setSheetIndex} />
          ) : null}
        </Card>
      ) : null}
    </div>
  );
}

/* ───────────────────────────── 上海清算所 · 业务分析 ───────────────────────────── */

function ShchAnalysisBrowser({ ctx, refreshTick }: { ctx: PluginContext; refreshTick: number }) {
  const [page, setPage] = useState(0);
  const [items, setItems] = useState<ShchAnalysisItem[]>([]);
  const [listLoading, setListLoading] = useState(false);
  const [listError, setListError] = useState('');
  const [selectedUrl, setSelectedUrl] = useState('');
  const [detail, setDetail] = useState<CbResearchDetail | null>(null);
  const [detailLoading, setDetailLoading] = useState(false);
  const [detailError, setDetailError] = useState('');
  const token = useRef(0);

  const loadDetail = useCallback(
    async (item: ShchAnalysisItem) => {
      setSelectedUrl(item.url);
      setDetail(null);
      setDetailError('');
      setDetailLoading(true);
      try {
        const body = await callApi(ctx, 'shch', 'analysis_detail', { url: item.url });
        const record = obj(body);
        setDetail(parseShchAnalysisDetail(text(record?.html), text(record?.url, item.url), item.title));
      } catch (cause) {
        setDetailError(errorText(cause));
      } finally {
        setDetailLoading(false);
      }
    },
    [ctx],
  );

  const loadPage = useCallback(
    async (targetPage: number) => {
      const current = ++token.current;
      setListLoading(true);
      setListError('');
      setItems([]);
      setSelectedUrl('');
      setDetail(null);
      setDetailError('');
      try {
        const body = await callApi(ctx, 'shch', 'analysis_index', { page: targetPage });
        if (current !== token.current) return;
        const record = obj(body);
        const html = text(record?.html);
        const url = text(record?.url, 'https://www.shclearing.com.cn/cpyyw/ywsj/ywfx/');
        const list = parseShchAnalysisList(html, url);
        setItems(list);
        setPage(targetPage);
        const first = list[0];
        if (first) void loadDetail(first);
      } catch (cause) {
        if (current === token.current) setListError(errorText(cause));
      } finally {
        if (current === token.current) setListLoading(false);
      }
    },
    [ctx, loadDetail],
  );

  useEffect(() => {
    void loadPage(0);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [refreshTick]);

  const columns: DataTableColumn<ShchAnalysisItem>[] = [
    { key: 'date', header: '日期', width: '110px', render: (row) => row.date },
    { key: 'title', header: '报告标题', render: (row) => row.title },
    {
      key: 'action',
      header: '操作',
      width: '86px',
      render: (row) => (
        <Button variant={selectedUrl === row.url ? 'primary' : 'secondary'} size="sm" onClick={() => void loadDetail(row)}>
          查看
        </Button>
      ),
    },
  ];

  return (
    <div className="wb-stack">
      <Card className="wb-stack">
        <SectionHeading
          title="业务分析"
          description="上海清算所债券业务运行分析与集中清算业务运行分析（月度公开报告，PDF 附件）。"
          actions={
            <div className="wb-row">
              <Button variant="secondary" size="sm" disabled={page === 0 || listLoading} onClick={() => void loadPage(page - 1)}>
                上一页
              </Button>
              <Badge tone="neutral">第 {page + 1} 页</Badge>
              <Button variant="secondary" size="sm" loading={listLoading} onClick={() => void loadPage(page + 1)}>
                下一页
              </Button>
            </div>
          }
        />
        <p className="wb-muted">来源：上海清算所 · 业务数据 · 业务分析（公开列表与文章页，PDF 为公开附件）。</p>
        {listError ? (
          <Callout tone="danger" title="获取业务分析列表失败">
            {listError}
          </Callout>
        ) : null}
        {listLoading ? (
          <div className="wb-row">
            <Spinner />
            <span className="wb-muted">正在读取业务分析列表…</span>
          </div>
        ) : null}
        {!listLoading && !listError && items.length === 0 ? (
          <EmptyState icon={<Icon name="file-text" size={22} />} title="这一页没有业务分析报告" />
        ) : null}
        {items.length > 0 ? (
          <DataTable columns={columns} rows={items} getRowKey={(row) => row.url} ariaLabel="上海清算所业务分析列表" />
        ) : null}
      </Card>

      {selectedUrl ? (
        <Card className="wb-stack">
          <SectionHeading
            title={detail?.title ?? (items.find((item) => item.url === selectedUrl)?.title ?? '业务分析报告')}
            description="公开文章页与 PDF 附件"
          />
          {detailError ? (
            <Callout tone="danger" title="读取业务分析正文失败">
              {detailError}
            </Callout>
          ) : null}
          {detailLoading ? (
            <div className="wb-row">
              <Spinner />
              <span className="wb-muted">正在读取文章页与附件链接…</span>
            </div>
          ) : null}
          {detail ? (
            <>
              <AttachmentList ctx={ctx} attachments={detail.attachments} />
              <p className="wb-muted">
                官方原文：<a href={detail.url} target="_blank" rel="noreferrer">{detail.url}</a>
              </p>
            </>
          ) : null}
        </Card>
      ) : null}
    </div>
  );
}

/* ───────────────────────────── 上海清算所 · 评级与披露检索 ───────────────────────────── */

const SHCH_DISCLOSURE_CHANNELS: Array<{ value: string; label: string }> = [
  { value: '177', label: '信用评级（评级报告）' },
  { value: '144', label: '发行披露' },
  { value: '155', label: '发行情况报告' },
  { value: '166', label: '交易流通要素公告' },
  { value: '1205', label: '专项品种' },
  { value: '189', label: '财务报告' },
  { value: '194', label: '重大事项及其他' },
  { value: '195', label: '兑付注销' },
  { value: '1332', label: '指数信息披露' },
];

function ShchDisclosureBrowser({ ctx, refreshTick }: { ctx: PluginContext; refreshTick: number }) {
  const [channelId, setChannelId] = useState('177');
  const [keyword, setKeyword] = useState('');
  const [startDate, setStartDate] = useState('');
  const [endDate, setEndDate] = useState('');
  const [items, setItems] = useState<ShchDisclosureItem[]>([]);
  const [total, setTotal] = useState(0);
  const [start, setStart] = useState(0);
  const [licenceCode, setLicenceCode] = useState('');
  const [listLoading, setListLoading] = useState(false);
  const [listError, setListError] = useState('');
  const [selectedUrl, setSelectedUrl] = useState('');
  const [detail, setDetail] = useState<CbResearchDetail | null>(null);
  const [detailLoading, setDetailLoading] = useState(false);
  const [detailError, setDetailError] = useState('');
  const token = useRef(0);
  const pageSize = 20;

  const loadDetail = useCallback(
    async (item: ShchDisclosureItem) => {
      setSelectedUrl(item.url);
      setDetail(null);
      setDetailError('');
      setDetailLoading(true);
      try {
        const body = await callApi(ctx, 'shch', 'disclosure_detail', { url: item.url });
        const record = obj(body);
        setDetail(parseShchDisclosureDetail(text(record?.html), text(record?.url, item.url), item.title));
      } catch (cause) {
        setDetailError(errorText(cause));
      } finally {
        setDetailLoading(false);
      }
    },
    [ctx],
  );

  const search = useCallback(
    async (
      nextStart: number,
      autoDetail: boolean,
      overrides?: { channelId?: string; keyword?: string; startDate?: string; endDate?: string },
    ) => {
      const current = ++token.current;
      setListLoading(true);
      setListError('');
      try {
        const searchKeyword = (overrides?.keyword ?? keyword).trim();
        const searchChannel = overrides?.channelId ?? channelId;
        const searchStartDate = overrides?.startDate ?? startDate;
        const searchEndDate = overrides?.endDate ?? endDate;
        const payload: JsonObject = {
          keyword: searchKeyword,
          channelId: searchChannel,
          start: nextStart,
          limit: pageSize,
        };
        if (searchStartDate) payload.startDate = searchStartDate;
        if (searchEndDate) payload.endDate = searchEndDate;
        if (nextStart > 0 && licenceCode) payload.licenceCode = licenceCode;
        const body = await callApi(ctx, 'shch', 'disclosure_search', payload);
        if (current !== token.current) return;
        const parsed = parseShchDisclosureList(body);
        if (!parsed.ok) throw new Error('上海清算所检索接口返回失败');
        setItems(parsed.items);
        setTotal(parsed.total);
        setLicenceCode(parsed.licenceCode);
        setStart(nextStart);
        const first = parsed.items[0];
        if (autoDetail && first) void loadDetail(first);
        else {
          setSelectedUrl('');
          setDetail(null);
        }
      } catch (cause) {
        if (current === token.current) setListError(errorText(cause));
      } finally {
        if (current === token.current) setListLoading(false);
      }
    },
    [channelId, ctx, endDate, keyword, licenceCode, loadDetail, startDate],
  );

  useEffect(() => {
    void search(0, true);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [refreshTick]);

  const columns: DataTableColumn<ShchDisclosureItem>[] = [
    { key: 'date', header: '发布日期', width: '110px', render: (row) => row.date },
    { key: 'title', header: '标题', render: (row) => row.title },
    {
      key: 'action',
      header: '操作',
      width: '86px',
      render: (row) => (
        <Button variant={selectedUrl === row.url ? 'primary' : 'secondary'} size="sm" onClick={() => void loadDetail(row)}>
          详情
        </Button>
      ),
    },
  ];

  const pageNumber = Math.floor(start / pageSize) + 1;
  const totalPages = Math.max(1, Math.ceil(total / pageSize));
  const rangeStart = total === 0 ? 0 : start + 1;
  const rangeEnd = Math.min(start + pageSize, total);

  return (
    <div className="wb-stack">
      <Card className="wb-stack">
        <SectionHeading
          title="信用评级与债券信息披露"
          description="按栏目、关键词和日期检索上海清算所公开披露；评级报告、募集说明书、财务报告等附件可直接下载。"
          actions={<Badge tone="neutral">公开检索</Badge>}
        />
        <div className="wb-grid-2">
          <Field label="披露栏目" htmlFor="shch-disclosure-channel">
            <Select id="shch-disclosure-channel" value={channelId} onChange={(event) => setChannelId(event.target.value)}>
              {SHCH_DISCLOSURE_CHANNELS.map((item) => (
                <option key={item.value} value={item.value}>
                  {item.label}
                </option>
              ))}
            </Select>
          </Field>
          <Field label="关键词" htmlFor="shch-disclosure-keyword" optional hint="如企业简称、债券简称或评级机构；留空按最新披露排列">
            <Input
              id="shch-disclosure-keyword"
              type="search"
              leading={<Icon name="search" size={14} />}
              placeholder="输入关键词"
              value={keyword}
              onChange={(event) => setKeyword(event.target.value)}
              onKeyDown={(event) => {
                if (event.key === 'Enter') void search(0, true);
              }}
            />
          </Field>
          <Field label="起始日期" htmlFor="shch-disclosure-start" optional>
            <Input id="shch-disclosure-start" type="date" value={startDate} onChange={(event) => setStartDate(event.target.value)} />
          </Field>
          <Field label="截止日期" htmlFor="shch-disclosure-end" optional>
            <Input id="shch-disclosure-end" type="date" value={endDate} onChange={(event) => setEndDate(event.target.value)} />
          </Field>
        </div>
        <div className="wb-row">
          <Button
            variant="primary"
            size="md"
            leadingIcon={<Icon name="search" size={14} />}
            loading={listLoading}
            onClick={() => void search(0, true)}
          >
            检索披露
          </Button>
          <Button
            variant="secondary"
            size="md"
            onClick={() => {
              setKeyword('');
              setStartDate('');
              setEndDate('');
              setChannelId('177');
              setLicenceCode('');
              void search(0, true, { channelId: '177', keyword: '', startDate: '', endDate: '' });
            }}
          >
            重置筛选
          </Button>
        </div>
        <p className="wb-muted">
          来源：上海清算所 · 债券信息披露（公开搜索接口）。栏目涵盖信用评级、发行披露、发行情况报告、交易流通要素公告、专项品种、财务报告、重大事项及其他、兑付注销、指数信息披露。
        </p>
        {listError ? (
          <Callout tone="danger" title="披露检索失败">
            {listError}
          </Callout>
        ) : null}
        {listLoading ? (
          <div className="wb-row">
            <Spinner />
            <span className="wb-muted">正在检索公开披露…</span>
          </div>
        ) : null}
        {!listLoading && !listError && items.length === 0 ? (
          <EmptyState
            icon={<Icon name="search" size={22} />}
            title="没有匹配的披露"
            description="请放宽日期范围、更换栏目，或缩短关键词。"
          />
        ) : null}
        {items.length > 0 ? (
          <DataTable
            columns={columns}
            rows={items}
            getRowKey={(row) => row.url}
            ariaLabel="上海清算所信息披露检索结果"
            footer={
              <div className="wb-row wb-row--between">
                <span className="wb-muted">
                  共 {total.toLocaleString('zh-CN')} 条 · 第 {rangeStart}–{rangeEnd} 条 · 第 {pageNumber} / {totalPages} 页
                </span>
                <div className="wb-row">
                  <Button
                    variant="secondary"
                    size="sm"
                    disabled={start === 0 || listLoading}
                    onClick={() => void search(Math.max(0, start - pageSize), false)}
                  >
                    上一页
                  </Button>
                  <Button
                    variant="secondary"
                    size="sm"
                    disabled={start + pageSize >= total || listLoading}
                    onClick={() => void search(start + pageSize, false)}
                  >
                    下一页
                  </Button>
                </div>
              </div>
            }
          />
        ) : null}
      </Card>

      {selectedUrl ? (
        <Card className="wb-stack">
          <SectionHeading
            title={detail?.title ?? (items.find((item) => item.url === selectedUrl)?.title ?? '披露详情')}
            description="官方披露页面的可下载附件"
          />
          {detailError ? (
            <Callout tone="danger" title="读取披露详情失败">
              {detailError}
            </Callout>
          ) : null}
          {detailLoading ? (
            <div className="wb-row">
              <Spinner />
              <span className="wb-muted">正在读取披露详情与附件链接…</span>
            </div>
          ) : null}
          {detail ? (
            <>
              <AttachmentList ctx={ctx} attachments={detail.attachments} />
              <p className="wb-muted">
                官方原文：<a href={detail.url} target="_blank" rel="noreferrer">{detail.url}</a>
              </p>
            </>
          ) : null}
        </Card>
      ) : null}
    </div>
  );
}

/* ───────────────────────────── 上海清算所面板 ───────────────────────────── */

function ShchPanel({
  ctx,
  section,
  onSectionChange,
  refreshTick,
}: {
  ctx: PluginContext;
  section: string;
  onSectionChange: (value: string) => void;
  refreshTick: number;
}) {
  return (
    <div className="wb-stack">
      <Card className="wb-stack">
        <SectionHeading
          title="上海清算所 · 公开数据"
          description="银行间市场清算所股份有限公司公开数据：每日业务统计、统计月报、业务分析、评级与信息披露。"
          actions={<Badge tone="success" dot>免登录官方公开源</Badge>}
        />
        <SegmentedControl
          value={section}
          onChange={onSectionChange}
          ariaLabel="上海清算所数据栏目"
          fullWidth
          options={[
            { value: 'daily', label: '每日业务统计' },
            { value: 'monthly', label: '统计月报' },
            { value: 'analysis', label: '业务分析' },
            { value: 'disclosure', label: '评级与披露' },
          ]}
        />
      </Card>
      {section === 'daily' ? <ShchDailyBrowser ctx={ctx} refreshTick={refreshTick} /> : null}
      {section === 'monthly' ? <ShchMonthlyBrowser ctx={ctx} refreshTick={refreshTick} /> : null}
      {section === 'analysis' ? <ShchAnalysisBrowser ctx={ctx} refreshTick={refreshTick} /> : null}
      {section === 'disclosure' ? <ShchDisclosureBrowser ctx={ctx} refreshTick={refreshTick} /> : null}
    </div>
  );
}

/* ───────────────────────────── 主面板 ───────────────────────────── */

function OfficialDataWorkspace({ ctx }: PanelProps) {
  const [source, setSource] = useState<'chinabond' | 'shch'>('chinabond');
  const [cbSection, setCbSection] = useState('monthly');
  const [shchSection, setShchSection] = useState('daily');
  const [cbTick, setCbTick] = useState(0);
  const [shchTick, setShchTick] = useState(0);

  useEffect(() => {
    const examples = [
      {
        id: 'cb-latest-monthly',
        title: '中债登 · 最新统计月报',
        hint: '自动读取最新月份并解析债券业务总览 XLSX',
        apply: () => {
          setSource('chinabond');
          setCbSection('monthly');
          setCbTick((value) => value + 1);
        },
      },
      {
        id: 'cb-custody',
        title: '中债登 · 最新债券托管情况',
        hint: '定位最新统计月报中的债券托管表',
        apply: () => {
          setSource('chinabond');
          setCbSection('monthly');
          setCbTick((value) => value + 1);
        },
      },
      {
        id: 'cb-settlement',
        title: '中债登 · 最新结算日报',
        hint: '读取银行间债券市场交易结算日报正文表格',
        apply: () => {
          setSource('chinabond');
          setCbSection('settlement');
          setCbTick((value) => value + 1);
        },
      },
      {
        id: 'cb-duration',
        title: '中债登 · 成交平均久期估算',
        hint: '中债指数公开久期 × 结算日报分券种现券结算面额（估算，非逐笔）',
        apply: () => {
          setSource('chinabond');
          setCbSection('duration');
          setCbTick((value) => value + 1);
        },
      },
      {
        id: 'cb-research',
        title: '中债登 · 最新研究报告',
        hint: '查看中债分析月报正文与附件',
        apply: () => {
          setSource('chinabond');
          setCbSection('research');
          setCbTick((value) => value + 1);
        },
      },
      {
        id: 'shch-daily',
        title: '上清所 · 最新每日业务统计',
        hint: '读取最新工作日集中清算与登记托管业务量',
        apply: () => {
          setSource('shch');
          setShchSection('daily');
          setShchTick((value) => value + 1);
        },
      },
      {
        id: 'shch-monthly',
        title: '上清所 · 最新统计月报',
        hint: '定位最近一期月报并解析多工作表 XLSX',
        apply: () => {
          setSource('shch');
          setShchSection('monthly');
          setShchTick((value) => value + 1);
        },
      },
      {
        id: 'shch-rating',
        title: '上清所 · 最新信用评级披露',
        hint: '检索最新评级报告并列出 PDF 附件',
        apply: () => {
          setSource('shch');
          setShchSection('disclosure');
          setShchTick((value) => value + 1);
        },
      },
    ];
    return ctx.examples.register('console', examples);
  }, [ctx]);

  return (
    <div className="wb-page wb-stack" data-testid="official-data-page">
      <PageHeader
        eyebrow="PUBLIC CREDIT DATA · 免登录公开数据接口"
        title="中债登 · 上清所数据"
        meta={
          <span className="wb-row">
            <Badge tone="success" dot>两个官方公开源</Badge>
            <Badge tone="neutral">无需账号</Badge>
          </span>
        }
        description="集中获取中央结算公司（中国债券信息网）与上海清算所的公开数据：托管与统计月报、债券持有者结构、每日业务统计、结算日报、业务分析、评级报告与披露附件。打开即取最新，切换年月或筛选条件自动刷新。"
        help={
          <>
            <strong>数据范围（免登录、公开渠道）</strong>
            <br />
            中债登：统计月报（8 张报表，含债券托管情况、持有者结构、交易结算等）、专项统计（境外投资者、绿色债券、关键期限国债收益率等）、结算日报正文、成交平均久期估算（公开数据代理口径）、研究分析月报/季报/年报与专题报告。
            <br />
            上清所：每日业务统计（集中清算与登记托管）、统计月报（XLSX 汇总 + 表一至表五 PDF）、业务分析 PDF、信用评级/信息披露检索与附件下载。
            <br />
            <strong>不包含</strong>：需付费或登录的中债估值/收益率曲线明细、逐笔成交与逐券久期、Wind/iFinD 等终端数据，以及任何非公开信息。“成交久期估算”仅取公开指数每日久期/市值指标用于估算，不提供指数全量历史下载或逐券估值；所有数据实时从官方站读取，下载文件保存在本机导出目录。
          </>
        }
        helpLabel="公开数据范围与限制"
      />

      <Callout tone="info" title="公开接口自动取数">
        所有栏目都通过 Workbench 内核白名单访问官方站，不需要额外密钥。默认打开中债登最新统计月报并解析 XLSX；每个栏目切换后自动加载。原始文件（XLSX / XLS / PDF / DOCX）可一键保存到本机导出目录。
      </Callout>

      <SegmentedControl
        value={source}
        onChange={(value) => setSource(value as 'chinabond' | 'shch')}
        ariaLabel="选择数据来源"
        fullWidth
        options={[
          { value: 'chinabond', label: '中央结算公司 · 中国债券信息网' },
          { value: 'shch', label: '上海清算所' },
        ]}
      />

      {source === 'chinabond' ? (
        <ChinaBondPanel
          ctx={ctx}
          section={cbSection}
          onSectionChange={setCbSection}
          refreshTick={cbTick}
        />
      ) : (
        <ShchPanel
          ctx={ctx}
          section={shchSection}
          onSectionChange={setShchSection}
          refreshTick={shchTick}
        />
      )}

      <p className="wb-muted">
        数据来源：中国债券信息网（www.chinabond.com.cn）、上海清算所（www.shclearing.com.cn）公开栏目。公开数据可能存在发布时滞或临时停更；重要业务决策请以官方原文和正式披露为准。
      </p>
    </div>
  );
}

export default definePlugin({
  panels: {
    console: OfficialDataWorkspace,
  },
  commands: {
    open: async (ctx) => {
      ctx.navigation.openPanel('console');
    },
  },
});
