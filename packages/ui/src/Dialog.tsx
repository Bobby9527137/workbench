import type { ReactNode } from 'react';
import * as DialogPrimitive from '@radix-ui/react-dialog';
import { X } from 'lucide-react';
import { cx } from './utils';

export const Dialog = DialogPrimitive.Root;
export const DialogTrigger = DialogPrimitive.Trigger;
export const DialogClose = DialogPrimitive.Close;

export interface DialogContentProps {
  title: ReactNode;
  description?: ReactNode;
  children: ReactNode;
  footer?: ReactNode;
  size?: 'sm' | 'md' | 'lg' | 'xl';
  className?: string;
  /** 隐藏右上角关闭按钮（例如自定义全屏面板） */
  hideClose?: boolean;
}

export function DialogContent({ title, description, children, footer, size = 'md', className, hideClose = false }: DialogContentProps) {
  return (
    <DialogPrimitive.Portal>
      <DialogPrimitive.Overlay className="wb-dialog__overlay" />
      <DialogPrimitive.Content className={cx('wb-dialog__content', `wb-dialog__content--${size}`, className)}>
        <div className="wb-dialog__header">
          <div className="wb-dialog__heading">
            <DialogPrimitive.Title className="wb-dialog__title">{title}</DialogPrimitive.Title>
            {description ? (
              <DialogPrimitive.Description className="wb-dialog__desc">{description}</DialogPrimitive.Description>
            ) : (
              <DialogPrimitive.Description className="wb-sr-only">{typeof title === 'string' ? title : '对话框'}</DialogPrimitive.Description>
            )}
          </div>
          {!hideClose ? (
            <DialogPrimitive.Close className="wb-icon-btn wb-icon-btn--ghost wb-icon-btn--sm" aria-label="关闭">
              <X size={16} aria-hidden="true" />
            </DialogPrimitive.Close>
          ) : null}
        </div>
        <div className="wb-dialog__body">{children}</div>
        {footer ? <div className="wb-dialog__footer">{footer}</div> : null}
      </DialogPrimitive.Content>
    </DialogPrimitive.Portal>
  );
}
