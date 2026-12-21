import { useEffect, useState } from 'react';
import type { MouseEvent as ReactMouseEvent } from 'react';
import { Button, Icon, Kbd, Tooltip, toast } from '@workbench/ui';
import iconUrl from '../assets/icon.svg';
import { describeError, getBackend } from '../lib/bridge';
import { readAppearance, resolveTheme, saveSetting, useUiStore } from '../state/uiStore';
import { cx } from '@workbench/ui';

const isMacPlatform = typeof navigator !== 'undefined' && /mac|iphone|ipad/i.test(navigator.platform || navigator.userAgent);

export function TitleBar() {
  const sidebarCollapsed = useUiStore((state) => state.sidebarCollapsed);
  const paletteOpen = useUiStore((state) => state.paletteOpen);
  const setPaletteOpen = useUiStore((state) => state.setPaletteOpen);
  const activeView = useUiStore((state) => state.activeView);
  const setActiveView = useUiStore((state) => state.setActiveView);
  const pendingTaskCount = useUiStore((state) => state.pendingTaskCount);
  const settings = useUiStore((state) => state.settings);
  const backend = getBackend();
  const isDesktop = backend.kind === 'tauri';
  const [maximized, setMaximized] = useState(false);
  const resolvedTheme = resolveTheme(readAppearance(settings).theme);

  useEffect(() => {
    if (!isDesktop) return undefined;
    let cancelled = false;
    let unlisten: (() => void) | undefined;
    const sync = async () => {
      try {
        const next = await backend.windowIsMaximized();
        if (!cancelled) setMaximized(next);
      } catch {
        // 忽略窗口状态读取失败，保持上一个图标。
      }
    };
    void sync();
    void backend
      .onWindowResized(() => {
        void sync();
      })
      .then((off) => {
        if (cancelled) off();
        else unlisten = off;
      })
      .catch(() => undefined);
    return () => {
      cancelled = true;
      unlisten?.();
    };
  }, [backend, isDesktop]);

  const toggleTheme = () => {
    const next = resolvedTheme === 'dark' ? 'light' : 'dark';
    void saveSetting('ui.theme', next);
  };

  const handleDoubleClick = (event: ReactMouseEvent<HTMLElement>) => {
    if (!isDesktop) return;
    if ((event.target as HTMLElement).closest('button')) return;
    void backend.windowToggleMaximize().catch(() => undefined);
  };

  return (
    <header
      className={cx('titlebar', sidebarCollapsed && 'titlebar--sidebar-collapsed')}
      data-tauri-drag-region
      onDoubleClick={handleDoubleClick}
    >
      <div className="titlebar__brand wb-drag" data-tauri-drag-region>
        <img src={iconUrl} alt="" className="titlebar__logo" draggable={false} />
        <span className="titlebar__name">Workbench</span>
        <span className="titlebar__tag wb-mono">LOCAL</span>
      </div>

      <div className="titlebar__center">
        <button
          type="button"
          className="titlebar__command"
          onClick={() => setPaletteOpen(true)}
          aria-label="打开命令面板"
          aria-expanded={paletteOpen}
        >
          <Icon name="search" size={14} />
          <span className="titlebar__command-label">搜索命令、页面与插件…</span>
          <span className="titlebar__command-kbd">
            <Kbd>{isMacPlatform ? '⌘' : 'Ctrl'}</Kbd>
            <Kbd>K</Kbd>
          </span>
        </button>
      </div>

      <div className="titlebar__right">
        {!isDesktop ? (
          <Tooltip content="当前通过浏览器预览运行，数据写入 localStorage；桌面端使用 SQLite 与 Tauri 内核。">
            <span className="titlebar__preview wb-mono" tabIndex={0}>
              BROWSER PREVIEW
            </span>
          </Tooltip>
        ) : null}

        <Tooltip content={activeView === 'overview' ? '刷新概览' : '回到工作台概览'}>
          <button
            type="button"
            className={cx('wb-icon-btn wb-icon-btn--ghost wb-icon-btn--sm', activeView === 'overview' && 'is-active')}
            aria-label="工作台概览"
            onClick={() => setActiveView('overview')}
          >
            <Icon name="layout-dashboard" size={16} />
          </button>
        </Tooltip>

        <Tooltip content={pendingTaskCount > 0 ? `${pendingTaskCount} 个任务正在处理` : '任务队列空闲'}>
          <button
            type="button"
            className={cx('wb-icon-btn wb-icon-btn--ghost wb-icon-btn--sm titlebar__task-btn', pendingTaskCount > 0 && 'is-active')}
            aria-label="任务队列"
            onClick={() => setActiveView('tasks')}
          >
            <Icon name="list-checks" size={16} />
            {pendingTaskCount > 0 ? <span className="titlebar__task-count wb-mono">{pendingTaskCount}</span> : null}
          </button>
        </Tooltip>

        <Tooltip content={resolvedTheme === 'dark' ? '切换到浅色外观' : '切换到深色外观'}>
          <button
            type="button"
            className="wb-icon-btn wb-icon-btn--ghost wb-icon-btn--sm"
            aria-label="切换外观"
            onClick={toggleTheme}
          >
            <Icon name={resolvedTheme === 'dark' ? 'sun' : 'moon'} size={16} />
          </button>
        </Tooltip>

        {isDesktop ? (
          <>
            <span className="titlebar__divider" aria-hidden="true" />
            <div className="window-controls" role="group" aria-label="窗口控制">
              <button
                type="button"
                className="window-controls__btn"
                aria-label="最小化窗口"
                title="最小化"
                onClick={() => {
                  void backend.windowMinimize().catch((error) => {
                    toast({ title: '窗口操作失败', description: describeError(error), tone: 'danger' });
                  });
                }}
              >
                <Icon name="minus" size={15} />
              </button>
              <button
                type="button"
                className="window-controls__btn"
                aria-label={maximized ? '还原窗口' : '最大化窗口'}
                title={maximized ? '还原' : '最大化'}
                onClick={() => {
                  void backend
                    .windowToggleMaximize()
                    .then(() => backend.windowIsMaximized())
                    .then(setMaximized)
                    .catch((error) => {
                      toast({ title: '窗口操作失败', description: describeError(error), tone: 'danger' });
                    });
                }}
              >
                {maximized ? (
                  <svg width="13" height="13" viewBox="0 0 13 13" aria-hidden="true" fill="none" stroke="currentColor" strokeWidth="1.3">
                    <rect x="2.8" y="1" width="8.2" height="8.2" rx="1.2" />
                    <path d="M9.3 11.2H2.8a1.5 1.5 0 0 1-1.5-1.5V3.4" />
                  </svg>
                ) : (
                  <svg width="13" height="13" viewBox="0 0 13 13" aria-hidden="true" fill="none" stroke="currentColor" strokeWidth="1.3">
                    <rect x="1.5" y="1.5" width="10" height="10" rx="1.6" />
                  </svg>
                )}
              </button>
              <button
                type="button"
                className="window-controls__btn window-controls__btn--close"
                aria-label="关闭窗口"
                title="关闭"
                onClick={() => {
                  void backend.windowClose().catch((error) => {
                    toast({ title: '窗口操作失败', description: describeError(error), tone: 'danger' });
                  });
                }}
              >
                <Icon name="x" size={16} />
              </button>
            </div>
          </>
        ) : (
          <Button variant="ghost" size="sm" className="titlebar__plugins" onClick={() => setActiveView('plugins')}>
            插件中心
          </Button>
        )}
      </div>
    </header>
  );
}
