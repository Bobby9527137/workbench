import { useEffect, useSyncExternalStore } from 'react';
import { createPortal } from 'react-dom';
import { AlertTriangle, CheckCircle2, Info, X, XCircle } from 'lucide-react';
import { cx } from './utils';

export type ToastTone = 'neutral' | 'success' | 'warning' | 'danger';

export interface ToastOptions {
  title: string;
  description?: string;
  tone?: ToastTone;
  /** 毫秒；0 表示不自动关闭 */
  duration?: number;
}

export interface ToastItem extends Required<Omit<ToastOptions, 'description'>> {
  id: string;
  description?: string;
}

let toasts: ToastItem[] = [];
const listeners = new Set<() => void>();
let seq = 0;

function emit() {
  for (const listener of listeners) listener();
}

/** 可在任意模块（含插件运行时）调用的全局通知入口。 */
export function toast(options: ToastOptions): string {
  const id = `toast-${++seq}`;
  const item: ToastItem = {
    id,
    title: options.title,
    description: options.description,
    tone: options.tone ?? 'neutral',
    duration: options.duration ?? 4200,
  };
  toasts = [...toasts.slice(-3), item];
  emit();
  return id;
}

export function dismissToast(id: string): void {
  toasts = toasts.filter((item) => item.id !== id);
  emit();
}

export function clearToasts(): void {
  toasts = [];
  emit();
}

function subscribe(listener: () => void) {
  listeners.add(listener);
  return () => listeners.delete(listener);
}

function getSnapshot() {
  return toasts;
}

const toneIcons = {
  neutral: Info,
  success: CheckCircle2,
  warning: AlertTriangle,
  danger: XCircle,
};

function ToastCard({ item }: { item: ToastItem }) {
  const Icon = toneIcons[item.tone];

  useEffect(() => {
    if (item.duration <= 0) return;
    const timer = window.setTimeout(() => dismissToast(item.id), item.duration);
    return () => window.clearTimeout(timer);
  }, [item.id, item.duration]);

  return (
    <div className={cx('wb-toast', `wb-toast--${item.tone}`)} role={item.tone === 'danger' ? 'alert' : 'status'}>
      <span className="wb-toast__icon">
        <Icon size={17} aria-hidden="true" />
      </span>
      <div className="wb-toast__body">
        <div className="wb-toast__title">{item.title}</div>
        {item.description ? <div className="wb-toast__desc">{item.description}</div> : null}
      </div>
      <button type="button" className="wb-toast__close" aria-label="关闭通知" onClick={() => dismissToast(item.id)}>
        <X size={14} aria-hidden="true" />
      </button>
    </div>
  );
}

export function Toaster() {
  const items = useSyncExternalStore(subscribe, getSnapshot, getSnapshot);
  if (typeof document === 'undefined') return null;
  return createPortal(
    <div className="wb-toaster" aria-live="polite" aria-relevant="additions">
      {items.map((item) => (
        <ToastCard key={item.id} item={item} />
      ))}
    </div>,
    document.body,
  );
}
