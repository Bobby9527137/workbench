import type { ReactNode } from 'react';
import * as TabsPrimitive from '@radix-ui/react-tabs';
import { cx } from './utils';

export const Tabs = TabsPrimitive.Root;

export function TabsList({ children, className, ariaLabel }: { children: ReactNode; className?: string; ariaLabel?: string }) {
  return (
    <TabsPrimitive.List className={cx('wb-tabs-list', className)} aria-label={ariaLabel}>
      {children}
    </TabsPrimitive.List>
  );
}

export interface TabsTriggerProps {
  value: string;
  children: ReactNode;
  count?: number;
  disabled?: boolean;
  className?: string;
}

export function TabsTrigger({ value, children, count, disabled, className }: TabsTriggerProps) {
  return (
    <TabsPrimitive.Trigger value={value} disabled={disabled} className={cx('wb-tabs-trigger', className)}>
      <span>{children}</span>
      {count !== undefined ? <span className="wb-tabs-trigger__count">{count}</span> : null}
    </TabsPrimitive.Trigger>
  );
}

export function TabsContent({ value, children, className }: { value: string; children: ReactNode; className?: string }) {
  return (
    <TabsPrimitive.Content value={value} className={cx('wb-tabs-content', className)}>
      {children}
    </TabsPrimitive.Content>
  );
}

export interface SegmentedOption<T extends string> {
  value: T;
  label: ReactNode;
  icon?: ReactNode;
  title?: string;
  disabled?: boolean;
}

export interface SegmentedControlProps<T extends string> {
  value: T;
  onChange: (value: T) => void;
  options: Array<SegmentedOption<T>>;
  ariaLabel?: string;
  size?: 'sm' | 'md';
  fullWidth?: boolean;
  className?: string;
}

export function SegmentedControl<T extends string>({
  value,
  onChange,
  options,
  ariaLabel,
  size = 'md',
  fullWidth = false,
  className,
}: SegmentedControlProps<T>) {
  return (
    <div
      className={cx('wb-segmented', `wb-segmented--${size}`, fullWidth && 'wb-segmented--full', className)}
      role="radiogroup"
      aria-label={ariaLabel}
    >
      {options.map((option) => {
        const active = option.value === value;
        return (
          <button
            key={option.value}
            type="button"
            role="radio"
            aria-checked={active}
            aria-label={option.title ?? (typeof option.label === 'string' ? option.label : undefined)}
            title={option.title}
            disabled={option.disabled}
            className={cx('wb-segmented__item', active && 'is-active')}
            onClick={() => onChange(option.value)}
          >
            {option.icon}
            <span>{option.label}</span>
          </button>
        );
      })}
    </div>
  );
}
