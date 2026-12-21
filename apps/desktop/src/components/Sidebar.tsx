import { useMemo } from 'react';
import { Icon, Tooltip, cx } from '@workbench/ui';
import { CORE_NAV, type CoreNavItem } from '../core/navigation';
import { useUiStore } from '../state/uiStore';

interface SidebarItemProps {
  icon: string;
  label: string;
  active: boolean;
  collapsed: boolean;
  onClick: () => void;
  badge?: number;
  tone?: 'default' | 'accent';
  testId?: string;
}

function SidebarItem({ icon, label, active, collapsed, onClick, badge, tone = 'default', testId }: SidebarItemProps) {
  const button = (
    <button
      type="button"
      className={cx('sidebar__item', active && 'is-active', collapsed && 'is-collapsed')}
      aria-current={active ? 'page' : undefined}
      aria-label={collapsed ? label : undefined}
      onClick={onClick}
      data-testid={testId}
    >
      <span className="sidebar__item-icon">
        <Icon name={icon} size={17} />
      </span>
      {!collapsed ? (
        <>
          <span className="sidebar__item-label">{label}</span>
          {badge !== undefined && badge > 0 ? (
            <span className={cx('sidebar__badge wb-mono', tone === 'accent' && 'sidebar__badge--accent')}>
              {badge > 99 ? '99+' : badge}
            </span>
          ) : null}
        </>
      ) : badge !== undefined && badge > 0 ? (
        <span className="sidebar__collapsed-dot" aria-hidden="true" />
      ) : null}
    </button>
  );

  if (!collapsed) return button;
  return (
    <Tooltip content={badge ? `${label} · ${badge}` : label} side="right">
      {button}
    </Tooltip>
  );
}

const SECTION_LABELS: Record<'workspace' | 'runtime' | 'tools' | 'system', string> = {
  workspace: '工作区',
  tools: '工具插件',
  runtime: '运行',
  system: '平台',
};

export function Sidebar() {
  const activeView = useUiStore((state) => state.activeView);
  const setActiveView = useUiStore((state) => state.setActiveView);
  const collapsed = useUiStore((state) => state.sidebarCollapsed);
  const setSidebarCollapsed = useUiStore((state) => state.setSidebarCollapsed);
  const inputCount = useUiStore((state) => state.inputCount);
  const pendingTaskCount = useUiStore((state) => state.pendingTaskCount);
  const pluginPanels = useUiStore((state) => state.pluginPanels);
  const plugins = useUiStore((state) => state.plugins);

  const activePlugins = useMemo(() => plugins.filter((plugin) => plugin.status === 'active').length, [plugins]);
  const workspaceItems = CORE_NAV.filter((item) => item.section === 'workspace');
  const runtimeItems = CORE_NAV.filter((item) => item.section === 'runtime');
  const systemItems = CORE_NAV.filter((item) => item.section === 'system');

  const badgeFor = (item: CoreNavItem): number | undefined => {
    if (item.view === 'inputs') return inputCount;
    if (item.view === 'tasks') return pendingTaskCount;
    return undefined;
  };

  return (
    <aside className={cx('sidebar', collapsed && 'is-collapsed')} aria-label="主导航">
      <div className="sidebar__scroll">
        <div className="sidebar__workspace">
          <div className="sidebar__workspace-mark" aria-hidden="true">
            <span />
            <span />
          </div>
          {!collapsed ? (
            <div className="sidebar__workspace-text">
              <div className="sidebar__workspace-label">本地工作区</div>
              <div className="sidebar__workspace-sub">LOCAL · NO CLOUD</div>
            </div>
          ) : null}
        </div>

        <nav className="sidebar__nav">
          <div className="sidebar__section">
            {!collapsed ? <div className="sidebar__section-label">{SECTION_LABELS.workspace}</div> : <div className="sidebar__divider" />}
            {workspaceItems.map((item) => (
              <SidebarItem
                key={item.view}
                icon={item.icon}
                label={item.shortTitle}
                active={activeView === item.view}
                collapsed={collapsed}
                badge={badgeFor(item)}
                onClick={() => setActiveView(item.view)}
                testId={`nav-${item.view}`}
              />
            ))}
          </div>

          <div className="sidebar__section">
            {!collapsed ? (
              <div className="sidebar__section-label sidebar__section-label--row">
                <span>{SECTION_LABELS.tools}</span>
                <span className="sidebar__section-count wb-mono">{pluginPanels.length}</span>
              </div>
            ) : (
              <div className="sidebar__divider" />
            )}
            {pluginPanels.map((panel) => (
              <SidebarItem
                key={panel.key}
                icon={panel.icon ?? 'puzzle'}
                label={panel.title}
                active={activeView === panel.key}
                collapsed={collapsed}
                onClick={() => setActiveView(panel.key)}
                tone="accent"
                testId={`nav-panel-${panel.pluginId}-${panel.panelId}`}
              />
            ))}
            {pluginPanels.length === 0 ? (
              collapsed ? (
                <Tooltip content="尚未启用工具插件 · 打开插件中心" side="right">
                  <button
                    type="button"
                    className="sidebar__item sidebar__item--ghost is-collapsed"
                    aria-label="打开插件中心"
                    onClick={() => setActiveView('plugins')}
                  >
                    <span className="sidebar__item-icon">
                      <Icon name="plus" size={17} />
                    </span>
                  </button>
                </Tooltip>
              ) : (
                <button type="button" className="sidebar__plugin-hint" onClick={() => setActiveView('plugins')}>
                  <span className="sidebar__plugin-hint-icon">
                    <Icon name="plus" size={14} />
                  </span>
                  <span>
                    <strong>尚未启用工具插件</strong>
                    <em>按契约接入后，会出现在这里</em>
                  </span>
                </button>
              )
            ) : null}
          </div>

          <div className="sidebar__section">
            {!collapsed ? <div className="sidebar__section-label">{SECTION_LABELS.runtime}</div> : <div className="sidebar__divider" />}
            {runtimeItems.map((item) => (
              <SidebarItem
                key={item.view}
                icon={item.icon}
                label={item.shortTitle}
                active={activeView === item.view}
                collapsed={collapsed}
                badge={badgeFor(item)}
                onClick={() => setActiveView(item.view)}
                testId={`nav-${item.view}`}
              />
            ))}
          </div>

          <div className="sidebar__section">
            {!collapsed ? <div className="sidebar__section-label">{SECTION_LABELS.system}</div> : <div className="sidebar__divider" />}
            {systemItems.map((item) => (
              <SidebarItem
                key={item.view}
                icon={item.icon}
                label={item.shortTitle}
                active={activeView === item.view}
                collapsed={collapsed}
                onClick={() => setActiveView(item.view)}
                testId={`nav-${item.view}`}
              />
            ))}
          </div>
        </nav>
      </div>

      <div className="sidebar__footer">
        {!collapsed ? (
          <div className="sidebar__local-card">
            <span className="sidebar__local-icon">
              <Icon name="shield-check" size={16} />
            </span>
            <div>
              <div className="sidebar__local-title">本地优先</div>
              <div className="sidebar__local-desc">数据只保存在这台设备</div>
            </div>
            <span className="sidebar__local-pulse" aria-hidden="true" />
          </div>
        ) : null}
        <button
          type="button"
          className={cx('sidebar__collapse', collapsed && 'is-collapsed')}
          onClick={() => setSidebarCollapsed(!collapsed)}
          aria-label={collapsed ? '展开侧边栏' : '收起侧边栏'}
          data-testid="sidebar-toggle"
        >
          <Icon name={collapsed ? 'panel-left-open' : 'panel-left-close'} size={16} />
          {!collapsed ? <span>收起侧边栏</span> : null}
        </button>
        {!collapsed ? (
          <div className="sidebar__meta wb-mono">
            {activePlugins} ACTIVE PLUGIN{activePlugins === 1 ? '' : 'S'} · KERNEL 0.1
          </div>
        ) : null}
      </div>
    </aside>
  );
}
