import iconUrl from '../assets/icon.svg';
import { Button, Icon, Kbd, Spinner } from '@workbench/ui';
import { useUiStore } from '../state/uiStore';
import { retryBootstrap } from '../core/bootstrap';

export function BootSplash({ variant, message, detail }: { variant: 'loading' | 'error'; message: string; detail?: string | null }) {
  return (
    <div className="boot" role={variant === 'error' ? 'alert' : 'status'} aria-live="polite">
      <div className="boot__glow" aria-hidden="true" />
      <div className="boot__card">
        <img src={iconUrl} alt="" className="boot__logo" draggable={false} />
        <div className="boot__eyebrow">LOCAL-FIRST DESKTOP WORKBENCH</div>
        <h1 className="boot__title">{variant === 'error' ? 'Workbench 未能启动' : '正在准备你的工作台'}</h1>
        <p className="boot__message">{message}</p>
        {detail ? <pre className="boot__detail">{detail}</pre> : null}
        {variant === 'loading' ? (
          <div className="boot__progress">
            <Spinner size={16} />
            <span>打开本地数据库 · 校验插件契约 · 装载设计系统</span>
          </div>
        ) : (
          <div className="boot__actions">
            <Button
              variant="primary"
              leadingIcon={<Icon name="rotate-ccw" size={14} />}
              onClick={() => {
                void retryBootstrap();
              }}
            >
              重新尝试
            </Button>
            <span className="boot__hint">
              仍失败时，请检查数据目录权限或查看终端日志 <Kbd>cargo run</Kbd>
            </span>
          </div>
        )}
      </div>
    </div>
  );
}

export function BootGate() {
  const boot = useUiStore((state) => state.boot);
  const bootError = useUiStore((state) => state.bootError);
  if (boot === 'error') {
    return <BootSplash variant="error" message="初始化壳层或本地内核时出现错误。" detail={bootError} />;
  }
  return <BootSplash variant="loading" message="本地优先 · 插件驱动 · 数据只保存在这台设备上" />;
}
