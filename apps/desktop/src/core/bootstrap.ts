import { toast } from '@workbench/ui';
import { describeError, getBackend } from '../lib/bridge';
import { applyAppearance, resolveInitialView, useUiStore } from '../state/uiStore';
import { eventBus } from './eventBus';
import { pluginRuntime } from './pluginRuntime';
import { taskManager } from './taskManager';

let bootstrapPromise: Promise<void> | null = null;
let systemThemeListenerBound = false;
let backendListenersBound = false;

async function refreshInputCount(): Promise<number> {
  try {
    const items = await getBackend().inputsList(500, 0);
    useUiStore.getState().setInputCount(items.length);
    return items.length;
  } catch (error) {
    console.warn('[workbench] input count refresh failed', describeError(error));
    return useUiStore.getState().inputCount;
  }
}

async function bindBackendListeners(): Promise<void> {
  if (backendListenersBound) return;
  backendListenersBound = true;
  const backend = getBackend();
  await backend.onInputCaptured((item) => {
    void refreshInputCount();
    eventBus.emit('inputs:changed', item);
  });
  await backend.onLog((entry) => {
    eventBus.emit('logs:appended', entry);
  });
}

async function runBootstrap(): Promise<void> {
  const store = useUiStore.getState();
  try {
    const backend = getBackend();
    const [bootstrap, settings] = await Promise.all([backend.systemBootstrap(), backend.settingsGetAll()]);
    applyAppearance(settings);
    store.hydrate(bootstrap, settings);

    if (!systemThemeListenerBound && typeof window.matchMedia === 'function') {
      systemThemeListenerBound = true;
      const media = window.matchMedia('(prefers-color-scheme: dark)');
      media.addEventListener('change', () => {
        const current = useUiStore.getState().settings;
        if ((current['ui.theme'] ?? 'system') === 'system') applyAppearance(current);
      });
    }

    await taskManager.init();
    await pluginRuntime.init();
    await refreshInputCount();

    const panels = useUiStore.getState().pluginPanels;
    const activeView = resolveInitialView(settings, panels);
    useUiStore.setState({ activeView });

    try {
      await bindBackendListeners();
    } catch (error) {
      console.warn('[workbench] failed to bind backend listeners', describeError(error));
    }

    useUiStore.getState().setBoot('ready');
    void backend
      .logAppend({
        level: 'info',
        source: 'kernel.ui',
        event: 'shell.ready',
        message: `壳层就绪 · ${bootstrap.runtime === 'tauri' ? 'Tauri 桌面端' : '浏览器预览'} · ${bootstrap.platform}/${bootstrap.arch}`,
        detail: { runtime: bootstrap.runtime, activeView, plugins: panels.length },
      })
      .catch(() => undefined);
  } catch (error) {
    const message = describeError(error);
    useUiStore.getState().setBoot('error', message);
    toast({ title: 'Workbench 启动失败', description: message, tone: 'danger', duration: 0 });
  }
}

export function bootstrapApplication(): Promise<void> {
  if (!bootstrapPromise) {
    bootstrapPromise = runBootstrap().catch((error) => {
      bootstrapPromise = null;
      throw error;
    });
  }
  return bootstrapPromise;
}

/** 供错误页"重试"使用：重置启动 Promise 后重新初始化。 */
export async function retryBootstrap(): Promise<void> {
  bootstrapPromise = null;
  backendListenersBound = false;
  useUiStore.getState().setBoot('loading', null);
  await bootstrapApplication();
}

export { refreshInputCount };
