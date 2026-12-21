import { useEffect, useRef, useState } from 'react';
import type { FocusEvent, KeyboardEvent, PointerEvent, ReactNode } from 'react';
import * as TooltipPrimitive from '@radix-ui/react-tooltip';
import { Icon } from './Icon';
import { cx } from './utils';

export interface HelpTipProps {
  /** 悬浮或点击后显示的说明内容 */
  content: ReactNode;
  /** 无障碍名称，默认“查看说明” */
  label?: string;
  side?: 'top' | 'right' | 'bottom' | 'left';
  align?: 'start' | 'center' | 'end';
  className?: string;
}

/**
 * 字段旁的小问号说明：
 * - 鼠标悬浮即显示，移出关闭；
 * - 点击可固定显示，再次点击或点击外部关闭（触屏上点击即切换）；
 * - 键盘 Tab 聚焦显示，Esc / 失焦关闭。
 * 说明内容统一渲染在 Radix Tooltip Portal 中。
 */
export function HelpTip({ content, label = '查看说明', side = 'top', align = 'center', className }: HelpTipProps) {
  const [open, setOpen] = useState(false);
  const pinnedRef = useRef(false);
  const pointerTypeRef = useRef<string>('mouse');
  const buttonRef = useRef<HTMLButtonElement | null>(null);

  useEffect(() => {
    if (!open) return undefined;
    const onOutside = (event: globalThis.PointerEvent) => {
      if (buttonRef.current && !buttonRef.current.contains(event.target as Node)) {
        pinnedRef.current = false;
        setOpen(false);
      }
    };
    document.addEventListener('pointerdown', onOutside, true);
    return () => document.removeEventListener('pointerdown', onOutside, true);
  }, [open]);

  const handlePointerEnter = (event: PointerEvent<HTMLButtonElement>) => {
    pointerTypeRef.current = event.pointerType;
    if (event.pointerType === 'mouse') setOpen(true);
  };

  const handlePointerLeave = () => {
    if (!pinnedRef.current) setOpen(false);
  };

  const handleClick = () => {
    if (pointerTypeRef.current === 'mouse') {
      // 鼠标点击一次固定住；已固定时再次点击关闭。
      pinnedRef.current = !pinnedRef.current;
      setOpen(pinnedRef.current);
      return;
    }
    // 触屏 / 触控笔：点击切换。
    pinnedRef.current = !pinnedRef.current;
    setOpen(pinnedRef.current);
  };

  const handleFocus = (event: FocusEvent<HTMLButtonElement>) => {
    // 仅键盘焦点（:focus-visible）自动展开；鼠标/触摸点击由 handleClick 控制。
    try {
      if (event.currentTarget.matches(':focus-visible')) setOpen(true);
    } catch {
      // 某些环境不支持 :focus-visible 时保持手动点击展开。
    }
  };

  const handleBlur = () => {
    pinnedRef.current = false;
    setOpen(false);
  };

  const handleKeyDown = (event: KeyboardEvent<HTMLButtonElement>) => {
    if (event.key === 'Escape') {
      pinnedRef.current = false;
      setOpen(false);
    }
  };

  return (
    <TooltipPrimitive.Root
      open={open}
      onOpenChange={(next) => {
        if (next) setOpen(true);
        else if (!pinnedRef.current) setOpen(false);
      }}
      delayDuration={100}
    >
      <TooltipPrimitive.Trigger asChild>
        <button
          ref={buttonRef}
          type="button"
          className={cx('wb-help-tip', className)}
          aria-label={label}
          aria-expanded={open}
          onPointerEnter={handlePointerEnter}
          onPointerLeave={handlePointerLeave}
          onPointerDown={(event) => {
            pointerTypeRef.current = event.pointerType;
          }}
          onClick={handleClick}
          onFocus={handleFocus}
          onBlur={handleBlur}
          onKeyDown={handleKeyDown}
        >
          <Icon name="circle-help" size={14} />
        </button>
      </TooltipPrimitive.Trigger>
      <TooltipPrimitive.Portal>
        <TooltipPrimitive.Content
          className="wb-tooltip"
          side={side}
          align={align}
          sideOffset={6}
          collisionPadding={10}
        >
          <div className="wb-help-tip__content">{content}</div>
        </TooltipPrimitive.Content>
      </TooltipPrimitive.Portal>
    </TooltipPrimitive.Root>
  );
}
