import type { HTMLAttributes, ReactNode } from 'react';
import { AlertTriangle, Info, LoaderCircle, TriangleAlert, XCircle } from 'lucide-react';
import { cx } from './utils';
import { Button } from './Button';
import { Icon } from './Icon';
import { HelpTip } from './HelpTip';
import { useExampleAction } from './ExampleAction';

/* ── Badge ─────────────────────────────────────────────────────────── */

export type Tone = 'neutral' | 'accent' | 'success' | 'warning' | 'danger' | 'info';

export interface BadgeProps extends HTMLAttributes<HTMLSpanElement> {
  tone?: Tone;
  dot?: boolean;
  icon?: ReactNode;
  mono?: boolean;
}

export function Badge({ tone = 'neutral', dot = false, icon, mono = false, className, children, ...rest }: BadgeProps) {
  return (
    <span className={cx('wb-badge', `wb-badge--${tone}`, mono && 'wb-mono', className)} {...rest}>
      {dot ? <span className="wb-badge__dot" aria-hidden="true" /> : null}
      {icon}
      {children}
    </span>
  );
}

/* ── Card ──────────────────────────────────────────────────────────── */

export interface CardProps extends HTMLAttributes<HTMLDivElement> {
  variant?: 'default' | 'flat' | 'outlined' | 'accent';
  padding?: 'none' | 'sm' | 'md' | 'lg';
  interactive?: boolean;
}

export function Card({ variant = 'default', padding = 'md', interactive = false, className, children, ...rest }: CardProps) {
  return (
    <div
      className={cx('wb-card', `wb-card--${variant}`, `wb-card--pad-${padding}`, interactive && 'wb-card--interactive', className)}
      {...rest}
    >
      {children}
    </div>
  );
}

/* ── PageHeader ────────────────────────────────────────────────────── */

export interface PageHeaderProps {
  eyebrow?: ReactNode;
  title: ReactNode;
  /** 次要说明：不再铺在页首，收进标题旁的小问号 Tooltip。 */
  help?: ReactNode;
  helpLabel?: string;
  description?: ReactNode;
  actions?: ReactNode;
  meta?: ReactNode;
  className?: string;
}

export function PageHeader({ eyebrow, title, help, helpLabel, description, actions, meta, className }: PageHeaderProps) {
  const exampleAction = useExampleAction();
  const hasActions = Boolean(actions) || Boolean(exampleAction);
  return (
    <header className={cx('wb-page-header', className)}>
      <div className="wb-page-header__main">
        {eyebrow ? <div className="wb-eyebrow">{eyebrow}</div> : null}
        <div className="wb-page-header__title-row">
          <h1 className="wb-page-header__title">{title}</h1>
          {help ? <HelpTip content={help} label={helpLabel ?? '查看页面说明'} /> : null}
          {meta}
        </div>
        {description ? <p className="wb-page-header__desc">{description}</p> : null}
      </div>
      {hasActions ? (
        <div className="wb-page-header__actions">
          {exampleAction ? (
            <Button
              variant="secondary"
              size="sm"
              leadingIcon={<Icon name="sparkles" size={14} />}
              onClick={exampleAction.onClick}
              disabled={exampleAction.disabled}
              title={exampleAction.title ?? '随机选一个实例，演示此功能的用法'}
              data-testid="random-example-button"
            >
              随机实例
            </Button>
          ) : null}
          {actions}
        </div>
      ) : null}
    </header>
  );
}

/* ── SectionHeading ────────────────────────────────────────────────── */

export interface SectionHeadingProps {
  title: ReactNode;
  /** 次要说明：渲染为标题旁的小问号 Tooltip。 */
  help?: ReactNode;
  helpLabel?: string;
  description?: ReactNode;
  actions?: ReactNode;
  className?: string;
}

export function SectionHeading({ title, help, helpLabel, description, actions, className }: SectionHeadingProps) {
  return (
    <div className={cx('wb-section-heading', className)}>
      <div>
        <div className="wb-section-heading__title-row">
          <h2 className="wb-section-heading__title">{title}</h2>
          {help ? <HelpTip content={help} label={helpLabel ?? '查看说明'} /> : null}
        </div>
        {description ? <p className="wb-section-heading__desc">{description}</p> : null}
      </div>
      {actions ? <div className="wb-section-heading__actions">{actions}</div> : null}
    </div>
  );
}

/* ── EmptyState ────────────────────────────────────────────────────── */

export interface EmptyStateProps {
  icon?: ReactNode;
  title: ReactNode;
  description?: ReactNode;
  action?: ReactNode;
  compact?: boolean;
  className?: string;
}

export function EmptyState({ icon, title, description, action, compact = false, className }: EmptyStateProps) {
  return (
    <div className={cx('wb-empty', compact && 'wb-empty--compact', className)}>
      {icon ? <div className="wb-empty__icon">{icon}</div> : null}
      <h3 className="wb-empty__title">{title}</h3>
      {description ? <p className="wb-empty__desc">{description}</p> : null}
      {action ? <div className="wb-empty__action">{action}</div> : null}
    </div>
  );
}

/* ── Callout ───────────────────────────────────────────────────────── */

export interface CalloutProps {
  tone?: 'info' | 'success' | 'warning' | 'danger' | 'neutral';
  title?: ReactNode;
  children?: ReactNode;
  icon?: ReactNode;
  action?: ReactNode;
  className?: string;
}

const calloutIcons = {
  info: <Info size={16} />,
  success: <Icon name="check-circle" size={16} />,
  warning: <AlertTriangle size={16} />,
  danger: <XCircle size={16} />,
  neutral: <Info size={16} />,
};

export function Callout({ tone = 'info', title, children, icon, action, className }: CalloutProps) {
  return (
    <div className={cx('wb-callout', `wb-callout--${tone}`, className)} role={tone === 'danger' ? 'alert' : undefined}>
      <span className="wb-callout__icon">{icon ?? calloutIcons[tone]}</span>
      <div className="wb-callout__body">
        {title ? <div className="wb-callout__title">{title}</div> : null}
        {children ? <div className="wb-callout__content">{children}</div> : null}
      </div>
      {action ? <div className="wb-callout__action">{action}</div> : null}
    </div>
  );
}

/* ── Progress / Spinner / Kbd ──────────────────────────────────────── */

export interface ProgressProps {
  value: number;
  tone?: 'accent' | 'success' | 'warning' | 'danger';
  size?: 'sm' | 'md';
  label?: string;
  className?: string;
}

export function Progress({ value, tone = 'accent', size = 'sm', label, className }: ProgressProps) {
  const clamped = Math.max(0, Math.min(1, Number.isFinite(value) ? value : 0));
  return (
    <div
      className={cx('wb-progress', `wb-progress--${tone}`, `wb-progress--${size}`, className)}
      role="progressbar"
      aria-label={label}
      aria-valuemin={0}
      aria-valuemax={100}
      aria-valuenow={Math.round(clamped * 100)}
    >
      <div className="wb-progress__bar" style={{ width: `${clamped * 100}%` }} />
    </div>
  );
}

export function Spinner({ size = 16, label = '加载中' }: { size?: number; label?: string }) {
  return (
    <span className="wb-spinner" role="status" aria-label={label}>
      <LoaderCircle size={size} className="wb-spin" aria-hidden="true" />
    </span>
  );
}

export function Kbd({ children, className }: { children: ReactNode; className?: string }) {
  return <kbd className={cx('wb-kbd', className)}>{children}</kbd>;
}

/* ── CodeBlock ─────────────────────────────────────────────────────── */

export interface CodeBlockProps {
  code: string;
  caption?: ReactNode;
  className?: string;
}

export function CodeBlock({ code, caption, className }: CodeBlockProps) {
  return (
    <div className={cx('wb-codeblock', className)}>
      {caption ? <div className="wb-codeblock__caption">{caption}</div> : null}
      <pre className="wb-codeblock__pre">
        <code>{code}</code>
      </pre>
    </div>
  );
}

export function Eyebrow({ children, className }: { children: ReactNode; className?: string }) {
  return <div className={cx('wb-eyebrow', className)}>{children}</div>;
}

export function WarningIcon() {
  return <TriangleAlert size={16} />;
}
