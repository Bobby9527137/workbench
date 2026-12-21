import { useEffect } from 'react';
import { Button, EmptyState, Icon, PageHeader, Toaster, TooltipProvider } from '@workbench/ui';
import { TitleBar } from './components/TitleBar';
import { Sidebar } from './components/Sidebar';
import { CommandPalette } from './components/CommandPalette';
import { BootGate } from './components/BootScreen';
import { ErrorBoundary } from './components/ErrorBoundary';
import { OverviewView } from './views/OverviewView';
import { InputsView } from './views/InputsView';
import { DataView } from './views/DataView';
import { PluginsView } from './views/PluginsView';
import { TasksView } from './views/TasksView';
import { LogsView } from './views/LogsView';
import { SettingsView } from './views/SettingsView';
import { bootstrapApplication } from './core/bootstrap';
import { pluginRuntime } from './core/pluginRuntime';
import { useUiStore } from './state/uiStore';

function NotFoundView({ onBack }: { onBack: () => void }) {
  return (
    <div className="page">
      <PageHeader eyebrow="SHELL / NOT FOUND" title="这个页面走丢了" description="它可能来自一个已停用的插件，或者导航目标已经不存在。" />
      <div className="surface-panel">
        <EmptyState
          icon={<Icon name="search" size={20} />}
          title="没有找到对应的页面或面板"
          description="回到工作台概览，或者打开命令面板重新选择。"
          action={
            <Button variant="primary" leadingIcon={<Icon name="layout-dashboard" size={15} />} onClick={onBack}>
              回到工作台概览
            </Button>
          }
        />
      </div>
    </div>
  );
}

function ActiveView() {
  const activeView = useUiStore((state) => state.activeView);
  const pluginPanels = useUiStore((state) => state.pluginPanels);
  const setActiveView = useUiStore((state) => state.setActiveView);

  switch (activeView) {
    case 'overview':
      return <OverviewView />;
    case 'inputs':
      return <InputsView />;
    case 'data':
      return <DataView />;
    case 'plugins':
      return <PluginsView />;
    case 'tasks':
      return <TasksView />;
    case 'logs':
      return <LogsView />;
    case 'settings':
      return <SettingsView />;
    default:
      break;
  }

  if (activeView.startsWith('panel:')) {
    const panel = pluginPanels.find((entry) => entry.key === activeView);
    if (panel) {
      const ctx = pluginRuntime.getContext(panel.pluginId);
      if (!ctx) {
        return (
          <div className="page">
            <PageHeader
              eyebrow={`EXTENSION / ${panel.pluginId.toUpperCase()}`}
              title={panel.title}
              description={panel.description ?? '该面板来自一个插件。'}
            />
            <div className="surface-panel">
              <EmptyState
                icon={<Icon name="puzzle" size={20} />}
                title="插件上下文尚未就绪"
                description="插件可能刚刚被停用或重新加载。请重新加载插件运行时，或回到插件中心查看状态。"
                action={
                  <div className="inline-actions">
                    <Button
                      variant="primary"
                      leadingIcon={<Icon name="refresh" size={14} />}
                      onClick={() => {
                        void pluginRuntime.reloadAll();
                      }}
                    >
                      重新加载插件运行时
                    </Button>
                    <Button variant="secondary" onClick={() => setActiveView('plugins')}>
                      打开插件中心
                    </Button>
                  </div>
                }
              />
            </div>
          </div>
        );
      }
      const Panel = panel.component;
      return (
        <ErrorBoundary
          resetKey={activeView}
          title={`插件面板「${panel.title}」渲染失败`}
          description="错误已被隔离在这个面板内；壳层与其他插件不受影响。可以重新加载插件运行时再试。"
          actionLabel="重新加载插件运行时"
          onAction={() => pluginRuntime.reloadAll()}
        >
          <Panel ctx={ctx} />
        </ErrorBoundary>
      );
    }
  }

  return <NotFoundView onBack={() => setActiveView('overview')} />;
}

export default function App() {
  const boot = useUiStore((state) => state.boot);
  const activeView = useUiStore((state) => state.activeView);

  useEffect(() => {
    void bootstrapApplication();
  }, []);

  useEffect(() => {
    const handleKeyDown = (event: KeyboardEvent) => {
      if ((event.ctrlKey || event.metaKey) && !event.altKey && event.key.toLowerCase() === 'k') {
        event.preventDefault();
        const store = useUiStore.getState();
        store.setPaletteOpen(!store.paletteOpen);
      }
    };
    window.addEventListener('keydown', handleKeyDown);
    return () => window.removeEventListener('keydown', handleKeyDown);
  }, []);

  if (boot !== 'ready') {
    return <BootGate />;
  }

  return (
    <TooltipProvider>
      <div className="wb-root wb-shell">
        <TitleBar />
        <div className="wb-shell__body">
          <Sidebar />
          <main className="wb-main" id="main-content">
            <ErrorBoundary resetKey={activeView} title="这个页面遇到了问题" description="错误已被隔离在当前区域，侧边栏与其他页面仍可继续使用。">
              <ActiveView />
            </ErrorBoundary>
          </main>
        </div>
        <CommandPalette />
        <Toaster />
      </div>
    </TooltipProvider>
  );
}
