import { forwardRef } from 'react';
import type { ButtonHTMLAttributes, ReactNode } from 'react';
import { LoaderCircle } from 'lucide-react';
import { cx } from './utils';

export type ButtonVariant = 'primary' | 'secondary' | 'ghost' | 'outline' | 'danger';
export type ButtonSize = 'sm' | 'md' | 'lg';

export interface ButtonProps extends ButtonHTMLAttributes<HTMLButtonElement> {
  variant?: ButtonVariant;
  size?: ButtonSize;
  loading?: boolean;
  block?: boolean;
  leadingIcon?: ReactNode;
  trailingIcon?: ReactNode;
}

export const Button = forwardRef<HTMLButtonElement, ButtonProps>(function Button(
  {
    variant = 'secondary',
    size = 'md',
    loading = false,
    block = false,
    leadingIcon,
    trailingIcon,
    className,
    children,
    disabled,
    type = 'button',
    ...rest
  },
  ref,
) {
  return (
    <button
      ref={ref}
      type={type}
      className={cx('wb-btn', `wb-btn--${variant}`, `wb-btn--${size}`, block && 'wb-btn--block', className)}
      disabled={disabled || loading}
      aria-busy={loading || undefined}
      {...rest}
    >
      {loading ? <LoaderCircle className="wb-spin" size={14} aria-hidden="true" /> : leadingIcon}
      {children !== undefined && children !== null ? <span className="wb-btn__label">{children}</span> : null}
      {trailingIcon}
    </button>
  );
});

export interface IconButtonProps extends Omit<ButtonHTMLAttributes<HTMLButtonElement>, 'children'> {
  /** 无障碍标签，同时作为原生 title 提示 */
  label: string;
  icon: ReactNode;
  variant?: 'ghost' | 'secondary' | 'outline';
  size?: 'sm' | 'md';
  active?: boolean;
  loading?: boolean;
}

export const IconButton = forwardRef<HTMLButtonElement, IconButtonProps>(function IconButton(
  { label, icon, variant = 'ghost', size = 'md', active = false, loading = false, className, disabled, type = 'button', ...rest },
  ref,
) {
  return (
    <button
      ref={ref}
      type={type}
      aria-label={label}
      title={label}
      aria-pressed={active || undefined}
      className={cx('wb-icon-btn', `wb-icon-btn--${variant}`, `wb-icon-btn--${size}`, active && 'is-active', className)}
      disabled={disabled || loading}
      {...rest}
    >
      {loading ? <LoaderCircle className="wb-spin" size={size === 'sm' ? 14 : 16} aria-hidden="true" /> : icon}
    </button>
  );
});
