import type { ExportFormat } from './contracts';

export interface ExportColumn {
  key: string;
  label: string;
}

export interface ExportTable {
  columns: ExportColumn[];
  rows: Array<Record<string, unknown>>;
}

export type SmartCopyMode = 'plain' | 'markdown' | 'single-line' | 'table';

const EXTENSION_BY_FORMAT: Record<ExportFormat, string> = {
  md: '.md',
  csv: '.csv',
  tsv: '.tsv',
  json: '.json',
  xlsx: '.xlsx',
  xls: '.xls',
  pdf: '.pdf',
  doc: '.doc',
  docx: '.docx',
  zip: '.zip',
  txt: '.txt',
  html: '.html',
};

export const SUPPORTED_EXPORT_FORMATS: ExportFormat[] = ['md', 'csv', 'tsv', 'json', 'xlsx', 'xls', 'pdf', 'doc', 'docx', 'zip', 'txt', 'html'];

function cellToString(value: unknown): string {
  if (value === null || value === undefined) return '';
  if (typeof value === 'string') return value;
  if (typeof value === 'number' || typeof value === 'boolean' || typeof value === 'bigint') return String(value);
  try {
    return JSON.stringify(value);
  } catch {
    return String(value);
  }
}

function csvCell(value: string): string {
  return /[",\r\n]/.test(value) ? `"${value.replace(/"/g, '""')}"` : value;
}

function htmlEscape(value: string): string {
  return value
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
    .replace(/'/g, '&#39;');
}

function mdEscape(value: string): string {
  return value.replace(/\\/g, '\\\\').replace(/\|/g, '\\|').replace(/\r?\n/g, '<br>');
}

export function tableToCsv(table: ExportTable): string {
  const lines = [table.columns.map((c) => csvCell(c.label)).join(',')];
  for (const row of table.rows) {
    lines.push(table.columns.map((c) => csvCell(cellToString(row[c.key]))).join(','));
  }
  return `${lines.join('\r\n')}\r\n`;
}

export function tableToTsv(table: ExportTable): string {
  const clean = (value: string) => value.replace(/\t/g, ' ').replace(/\r?\n/g, ' ');
  const lines = [table.columns.map((c) => clean(c.label)).join('\t')];
  for (const row of table.rows) {
    lines.push(table.columns.map((c) => clean(cellToString(row[c.key]))).join('\t'));
  }
  return `${lines.join('\n')}\n`;
}

export function tableToMarkdown(table: ExportTable): string {
  const header = `| ${table.columns.map((c) => mdEscape(c.label)).join(' | ')} |`;
  const divider = `| ${table.columns.map(() => '---').join(' | ')} |`;
  const body = table.rows.map((row) => `| ${table.columns.map((c) => mdEscape(cellToString(row[c.key]))).join(' | ')} |`);
  return [header, divider, ...body].join('\n');
}

export function tableToHtml(table: ExportTable): string {
  const head = table.columns.map((c) => `<th>${htmlEscape(c.label)}</th>`).join('');
  const body = table.rows
    .map(
      (row) =>
        `<tr>${table.columns.map((c) => `<td>${htmlEscape(cellToString(row[c.key]))}</td>`).join('')}</tr>`,
    )
    .join('\n');
  return `<!doctype html>
<html lang="zh-CN">
<head>
<meta charset="utf-8">
<meta name="viewport" content="width=device-width, initial-scale=1">
<title>Workbench 导出</title>
<style>
  body { font-family: -apple-system, BlinkMacSystemFont, "Segoe UI", "PingFang SC", "Microsoft YaHei", sans-serif; margin: 32px; color: #1f1e1a; background: #faf8f2; }
  table { border-collapse: collapse; width: 100%; font-size: 14px; }
  th, td { border: 1px solid #d9d3c7; padding: 8px 12px; text-align: left; vertical-align: top; }
  th { background: #f0ece2; font-weight: 600; }
</style>
</head>
<body>
<table>
<thead><tr>${head}</tr></thead>
<tbody>
${body}
</tbody>
</table>
</body>
</html>
`;
}

/** 生成 xlsx（base64）。xlsx 库按需加载，只在真正导出 Excel 时进入内存。 */
export async function tableToXlsxBase64(table: ExportTable, sheetName = 'Workbench'): Promise<string> {
  const XLSX = await import('xlsx');
  const aoa: unknown[][] = [table.columns.map((c) => c.label)];
  for (const row of table.rows) {
    aoa.push(
      table.columns.map((c) => {
        const value = row[c.key];
        if (value === null || value === undefined) return '';
        if (typeof value === 'object') {
          try {
            return JSON.stringify(value);
          } catch {
            return String(value);
          }
        }
        return value;
      }),
    );
  }
  const sheet = XLSX.utils.aoa_to_sheet(aoa);
  const widths = table.columns.map((col, index) => {
    const samples = [col.label, ...table.rows.map((row) => cellToString(row[col.key]))];
    const longest = samples.reduce((max, item) => Math.max(max, Math.min(48, item.length)), 8);
    return { wch: Math.max(10, Math.min(48, longest + 2), index === 0 ? 10 : 8) };
  });
  sheet['!cols'] = widths;
  const book = XLSX.utils.book_new();
  XLSX.utils.book_append_sheet(book, sheet, sanitizeSheetName(sheetName));
  const output = XLSX.write(book, { type: 'base64', bookType: 'xlsx' }) as string;
  return output;
}

function sanitizeSheetName(name: string): string {
  const cleaned = name.replace(/[\\/?*[\]:]/g, ' ').trim().slice(0, 31);
  return cleaned || 'Workbench';
}

/** 把任意文本渲染为指定格式；json 需要传入可序列化对象或已编码的 JSON 字符串。 */
export function renderExport(content: string, format: ExportFormat): string {
  switch (format) {
    case 'json': {
      try {
        return `${JSON.stringify(JSON.parse(content), null, 2)}\n`;
      } catch {
        return `${JSON.stringify(content, null, 2)}\n`;
      }
    }
    case 'md':
    case 'csv':
    case 'tsv':
    case 'txt':
    case 'html':
    case 'xlsx':
    case 'xls':
    case 'pdf':
    case 'doc':
    case 'docx':
    case 'zip':
      return content;
  }
}

/** 清理文件名：去目录、非法字符与首尾点，保证只落在导出目录内。 */
export function normalizeFilename(input: string, format: ExportFormat | string): string {
  const base = input.split(/[\\/]/).pop() ?? '';
  let cleaned = base
    .replace(/[<>:"|?*\u0000-\u001f]/g, '-')
    .replace(/\s+/g, '-')
    .replace(/^[.\-]+|[.\-]+$/g, '')
    .replace(/-+/g, '-')
    .trim();
  if (!cleaned) cleaned = 'workbench-export';
  const ext = EXTENSION_BY_FORMAT[format as ExportFormat] ?? `.${format.replace(/[^a-z0-9]/gi, '') || 'txt'}`;
  if (!cleaned.toLowerCase().endsWith(ext.toLowerCase())) cleaned += ext;
  return cleaned.slice(0, 120);
}

/**
 * 智能复制格式化：
 * - plain：统一换行、去行尾空白、折叠过多空行
 * - markdown：在 plain 基础上去掉尾部空行，保留 Markdown 结构
 * - single-line：压缩为单行，适合粘贴到标题、搜索框
 * - table：把 Markdown 表格转为 TSV；没有表格时回退为 plain
 */
export function formatSmartCopy(text: string, mode: SmartCopyMode = 'plain'): string {
  const normalized = text
    .replace(/\r\n?/g, '\n')
    .split('\n')
    .map((line) => line.replace(/[ \t]+$/g, ''))
    .join('\n')
    .replace(/\n{3,}/g, '\n\n')
    .trim();

  if (mode === 'single-line') return normalized.replace(/\s+/g, ' ').trim();
  if (mode === 'markdown') return `${normalized.replace(/\n+$/g, '')}\n`;
  if (mode === 'table') {
    const splitRow = (line: string): string[] => {
      const inner = line.slice(1, -1);
      const cells: string[] = [];
      let current = '';
      for (let index = 0; index < inner.length; index += 1) {
        const char = inner[index];
        if (char === '\\' && inner[index + 1] === '|') {
          current += '|';
          index += 1;
        } else if (char === '|') {
          cells.push(current.trim());
          current = '';
        } else {
          current += char;
        }
      }
      cells.push(current.trim());
      return cells;
    };
    const rows = normalized
      .split('\n')
      .map((line) => line.trim())
      .filter((line) => line.startsWith('|') && line.endsWith('|'))
      .map(splitRow)
      .filter((cells) => !cells.every((cell) => /^:?-{3,}:?$/.test(cell)));
    if (rows.length === 0) return normalized;
    return `${rows.map((cells) => cells.join('\t')).join('\n')}\n`;
  }
  return normalized;
}

export function formatBytes(bytes: number): string {
  if (!Number.isFinite(bytes) || bytes <= 0) return '0 B';
  const units = ['B', 'KB', 'MB', 'GB', 'TB'];
  const exponent = Math.min(Math.floor(Math.log(bytes) / Math.log(1024)), units.length - 1);
  const value = bytes / 1024 ** exponent;
  return `${value >= 10 || exponent === 0 ? value.toFixed(0) : value.toFixed(1)} ${units[exponent]}`;
}

/** 把 Markdown 表格 + 标题拼成一份简单报告（示例插件与通用导出复用）。 */
export function buildMarkdownDocument(options: { title: string; summary?: string; table?: ExportTable; footer?: string }): string {
  const sections = [`# ${options.title}`];
  if (options.summary) sections.push(options.summary);
  if (options.table) sections.push(tableToMarkdown(options.table));
  if (options.footer) sections.push('---', options.footer);
  return `${sections.join('\n\n')}\n`;
}
