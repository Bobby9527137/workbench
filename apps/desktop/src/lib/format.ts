import { formatBytes, formatSmartCopy, type JsonValue } from '@workbench/sdk';

export { formatBytes };

export function formatDateTime(iso: string | null | undefined): string {
  if (!iso) return '—';
  const date = new Date(iso);
  if (Number.isNaN(date.getTime())) return '—';
  const pad = (value: number) => String(value).padStart(2, '0');
  return `${date.getFullYear()}-${pad(date.getMonth() + 1)}-${pad(date.getDate())} ${pad(date.getHours())}:${pad(date.getMinutes())}:${pad(date.getSeconds())}`;
}

export function formatShortTime(iso: string | null | undefined): string {
  if (!iso) return '—';
  const date = new Date(iso);
  if (Number.isNaN(date.getTime())) return '—';
  const pad = (value: number) => String(value).padStart(2, '0');
  return `${pad(date.getHours())}:${pad(date.getMinutes())}:${pad(date.getSeconds())}`;
}

export function relativeTime(iso: string | null | undefined): string {
  if (!iso) return '—';
  const timestamp = new Date(iso).getTime();
  if (Number.isNaN(timestamp)) return '—';
  const diff = Date.now() - timestamp;
  const abs = Math.abs(diff);
  const suffix = diff >= 0 ? '前' : '后';
  if (abs < 10_000) return '刚刚';
  if (abs < 60_000) return `${Math.floor(abs / 1000)} 秒${suffix}`;
  if (abs < 3_600_000) return `${Math.floor(abs / 60_000)} 分钟${suffix}`;
  if (abs < 86_400_000) return `${Math.floor(abs / 3_600_000)} 小时${suffix}`;
  if (abs < 7 * 86_400_000) return `${Math.floor(abs / 86_400_000)} 天${suffix}`;
  return formatDateTime(iso).slice(0, 10);
}

export function formatCount(value: number): string {
  if (!Number.isFinite(value)) return '0';
  return value >= 10_000 ? value.toLocaleString('zh-CN') : String(value);
}

export function prettyJson(value: unknown): string {
  try {
    return JSON.stringify(value, null, 2);
  } catch {
    return String(value);
  }
}

export function shortJsonPreview(value: unknown, max = 110): string {
  let text: string;
  try {
    text = typeof value === 'string' ? value : JSON.stringify(value);
  } catch {
    text = String(value);
  }
  if (!text) return '—';
  return text.length > max ? `${text.slice(0, max)}…` : text;
}

export function slugPreview(value: JsonValue | null | undefined): string {
  if (value === null || value === undefined) return '—';
  return shortJsonPreview(value, 90);
}

/** 把多行文本压成一行，用于表格中的日志消息。 */
export function oneLine(value: string, max = 120): string {
  const text = value.split(/\s+/).filter(Boolean).join(' ');
  return text.length > max ? `${text.slice(0, max)}…` : text;
}

export function humanSize(bytes: number): string {
  return formatBytes(bytes);
}

export function copySmartText(text: string, mode: 'plain' | 'markdown' | 'single-line' | 'table' = 'plain'): string {
  return formatSmartCopy(text, mode);
}

export function percent(value: number): string {
  return `${Math.round(Math.max(0, Math.min(1, value)) * 100)}%`;
}

export function formatUptime(startedAt: string | null | undefined): string {
  if (!startedAt) return '—';
  const diff = Date.now() - new Date(startedAt).getTime();
  if (!Number.isFinite(diff) || diff < 0) return '—';
  const minutes = Math.floor(diff / 60_000);
  if (minutes < 1) return '不到 1 分钟';
  if (minutes < 60) return `${minutes} 分钟`;
  const hours = Math.floor(minutes / 60);
  if (hours < 24) return `${hours} 小时 ${minutes % 60} 分钟`;
  return `${Math.floor(hours / 24)} 天 ${hours % 24} 小时`;
}

export function makeTitleFromContent(content: string, fallback = '未命名输入'): string {
  const firstLine = content
    .split(/\r?\n/)
    .map((line) => line.trim())
    .find(Boolean);
  if (!firstLine) return fallback;
  return firstLine.length > 36 ? `${firstLine.slice(0, 36)}…` : firstLine;
}
