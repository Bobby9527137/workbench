import { forwardRef, useId } from 'react';
import type { InputHTMLAttributes, ReactNode, SelectHTMLAttributes, TextareaHTMLAttributes } from 'react';
import * as SwitchPrimitive from '@radix-ui/react-switch';
import { ChevronDown } from 'lucide-react';
import { cx } from './utils';
import { HelpTip } from './HelpTip';

export interface FieldProps {
  label?: ReactNode;
  hint?: ReactNode;
  error?: ReactNode;
  /** 次要解释：显示为字段名旁的小问号 Tooltip。 */
  help?: ReactNode;
  helpLabel?: string;
  htmlFor?: string;
  optional?: boolean;
  className?: string;
  children: ReactNode;
}

export function Field({ label, hint, error, help, helpLabel, htmlFor, optional, className, children }: FieldProps) {
  return (
    <div className={cx('wb-field', className)}>
      {label ? (
        <label className="wb-field__label" htmlFor={htmlFor}>
          <span>{label}</span>
          {help ? <HelpTip content={help} label={helpLabel ?? (typeof label === 'string' ? `${label}说明` : '字段说明')} /> : null}
          {optional ? <span className="wb-field__optional">可选</span> : null}
        </label>
      ) : null}
      {children}
      {error ? (
        <p className="wb-field__error" role="alert">
          {error}
        </p>
      ) : hint ? (
        <p className="wb-field__hint">{hint}</p>
      ) : null}
    </div>
  );
}

export interface InputProps extends InputHTMLAttributes<HTMLInputElement> {
  invalid?: boolean;
  leading?: ReactNode;
  trailing?: ReactNode;
  inputSize?: 'sm' | 'md';
}

export const Input = forwardRef<HTMLInputElement, InputProps>(function Input(
  { invalid = false, leading, trailing, inputSize = 'md', className, ...rest },
  ref,
) {
  if (leading || trailing) {
    return (
      <div className={cx('wb-input-wrap', `wb-input-wrap--${inputSize}`, invalid && 'is-invalid', className)}>
        {leading ? <span className="wb-input-wrap__affix">{leading}</span> : null}
        <input ref={ref} className="wb-input wb-input--bare" aria-invalid={invalid || undefined} {...rest} />
        {trailing ? <span className="wb-input-wrap__affix">{trailing}</span> : null}
      </div>
    );
  }
  return (
    <input
      ref={ref}
      className={cx('wb-input', `wb-input--${inputSize}`, invalid && 'is-invalid', className)}
      aria-invalid={invalid || undefined}
      {...rest}
    />
  );
});

export interface TextareaProps extends TextareaHTMLAttributes<HTMLTextAreaElement> {
  invalid?: boolean;
  autoGrow?: boolean;
}

export const Textarea = forwardRef<HTMLTextAreaElement, TextareaProps>(function Textarea(
  { invalid = false, autoGrow = false, className, rows = 4, ...rest },
  ref,
) {
  return (
    <textarea
      ref={ref}
      rows={rows}
      className={cx('wb-textarea', autoGrow && 'wb-textarea--auto', invalid && 'is-invalid', className)}
      aria-invalid={invalid || undefined}
      {...rest}
    />
  );
});

export interface SelectProps extends SelectHTMLAttributes<HTMLSelectElement> {
  selectSize?: 'sm' | 'md';
}

export const Select = forwardRef<HTMLSelectElement, SelectProps>(function Select(
  { selectSize = 'md', className, children, ...rest },
  ref,
) {
  return (
    <span className={cx('wb-select', `wb-select--${selectSize}`, className)}>
      <select ref={ref} className="wb-select__native" {...rest}>
        {children}
      </select>
      <ChevronDown size={14} className="wb-select__chevron" aria-hidden="true" />
    </span>
  );
});

export interface SwitchProps {
  checked: boolean;
  onCheckedChange: (checked: boolean) => void;
  disabled?: boolean;
  id?: string;
  ariaLabel?: string;
}

export function Switch({ checked, onCheckedChange, disabled, id, ariaLabel }: SwitchProps) {
  return (
    <SwitchPrimitive.Root
      id={id}
      className="wb-switch"
      checked={checked}
      onCheckedChange={onCheckedChange}
      disabled={disabled}
      aria-label={ariaLabel}
    >
      <SwitchPrimitive.Thumb className="wb-switch__thumb" />
    </SwitchPrimitive.Root>
  );
}

export interface SwitchRowProps {
  checked: boolean;
  onCheckedChange: (checked: boolean) => void;
  label: ReactNode;
  /** 次要解释：显示为开关名旁的小问号 Tooltip，而非常驻描述段落。 */
  help?: ReactNode;
  helpLabel?: string;
  description?: ReactNode;
  disabled?: boolean;
}

export function SwitchRow({ checked, onCheckedChange, label, help, helpLabel, description, disabled }: SwitchRowProps) {
  const id = useId();
  return (
    <div className={cx('wb-switch-row', disabled && 'is-disabled')}>
      <div className="wb-switch-row__text">
        <div className="wb-switch-row__label-row">
          <label htmlFor={id} className="wb-switch-row__label">
            {label}
          </label>
          {help ? <HelpTip content={help} label={helpLabel ?? '开关说明'} /> : null}
        </div>
        {description ? <p className="wb-switch-row__desc">{description}</p> : null}
      </div>
      <Switch id={id} checked={checked} onCheckedChange={onCheckedChange} disabled={disabled} ariaLabel={typeof label === 'string' ? label : undefined} />
    </div>
  );
}

export interface CheckboxRowProps {
  checked: boolean;
  onCheckedChange: (checked: boolean) => void;
  label: ReactNode;
  description?: ReactNode;
  disabled?: boolean;
}

export function CheckboxRow({ checked, onCheckedChange, label, description, disabled }: CheckboxRowProps) {
  return (
    <label className={cx('wb-check-row', disabled && 'is-disabled')}>
      <input
        type="checkbox"
        className="wb-checkbox"
        checked={checked}
        disabled={disabled}
        onChange={(event) => onCheckedChange(event.target.checked)}
      />
      <span className="wb-check-row__text">
        <span className="wb-check-row__label">{label}</span>
        {description ? <span className="wb-check-row__desc">{description}</span> : null}
      </span>
    </label>
  );
}
