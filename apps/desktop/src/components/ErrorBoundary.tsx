import { Component, type ErrorInfo, type ReactNode } from 'react';
import { Button, EmptyState, Icon } from '@workbench/ui';
import { describeError } from '../lib/bridge';

interface ErrorBoundaryProps {
  children: ReactNode;
  /** 变化时自动清除错误状态（例如切换页面） */
  resetKey?: string;
  title?: string;
  description?: string;
  actionLabel?: string;
  onAction?: () => void | Promise<void>;
  compact?: boolean;
}

interface ErrorBoundaryState {
  error: Error | null;
}

export class ErrorBoundary extends Component<ErrorBoundaryProps, ErrorBoundaryState> {
  state: ErrorBoundaryState = { error: null };

  static getDerivedStateFromError(error: Error): ErrorBoundaryState {
    return { error };
  }

  componentDidCatch(error: Error, info: ErrorInfo): void {
    console.error('[workbench] render boundary caught an error', error, info.componentStack);
  }

  componentDidUpdate(previousProps: ErrorBoundaryProps): void {
    if (this.state.error && previousProps.resetKey !== this.props.resetKey) {
      this.setState({ error: null });
    }
  }

  private handleAction = () => {
    const { onAction } = this.props;
    if (onAction) {
      void Promise.resolve(onAction()).catch(() => undefined);
    } else {
      this.setState({ error: null });
    }
  };

  render() {
    const { error } = this.state;
    if (!error) return this.props.children;
    return (
      <EmptyState
        className={this.props.compact ? 'wb-error-boundary wb-error-boundary--compact' : 'wb-error-boundary'}
        icon={<Icon name="triangle-alert" size={20} />}
        title={this.props.title ?? '这个页面遇到了问题'}
        description={
          <>
            {this.props.description ?? '错误已被隔离在当前区域，其余工作台仍可继续使用。'}
            <span className="wb-error-boundary__detail">{describeError(error)}</span>
          </>
        }
        action={
          <Button variant="secondary" leadingIcon={<Icon name="rotate-ccw" size={14} />} onClick={this.handleAction}>
            {this.props.actionLabel ?? '重试'}
          </Button>
        }
      />
    );
  }
}
