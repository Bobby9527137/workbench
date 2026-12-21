import { create } from 'zustand';
import { toast } from '@workbench/ui';
import type { BootstrapInfo, JsonValue } from '@workbench/sdk';
import { eventBus } from '../core/eventBus';
import type {
  AccentName,
  AppearanceSettings,
  Density,
  PluginViewEntry,
  ResolvedTheme,
  RuntimePanel,
  RuntimePluginCommand,
  ThemePreference,
} from '../core/appTypes';
import { isCoreView } from '../core/appTypes';
import { getBackend, describeError } from '../lib/bridge';

const CACHE_THEME = 'workbench.cache.theme';
const CACHE_ACCENT = 'workbench.cache.accent';
const CACHE_DENSITY = 'workbench.cache.density';

export interface UiState {
  boot: 'loading' | 'ready' | 'error';
  bootError: string | null;
  bootstrap: BootstrapInfo | null;
  settings: Record<string, JsonValue>;
  plugins: PluginViewEntry[];
  pluginPanels: RuntimePanel[];
  pluginCommands: RuntimePluginCommand[];
  activeView: string;
  sidebarCollapsed: boolean;
  paletteOpen: boolean;
  inputCount: number;
  pendingTaskCount: number;
  setBoot: (boot: UiState['boot'], error?: string | null) => void;
  hydrate: (bootstrap: BootstrapInfo, settings: Record<string, JsonValue>) => void;
  setActiveView: (view: string) => void;
  setPaletteOpen: (open: boolean) => void;
  setSidebarCollapsed: (collapsed: boolean) => void;
  setPlugins: (plugins: PluginViewEntry[]) => void;
  setPluginContributions: (panels: RuntimePanel[], commands: RuntimePluginCommand[]) => void;
  setInputCount: (count: number) => void;
  setPendingTaskCount: (count: number) => void;
}

export const useUiStore = create<UiState>((set, get) => ({
  boot: 'loading',
  bootError: null,
  bootstrap: null,
  settings: {},
  plugins: [],
  pluginPanels: [],
  pluginCommands: [],
  activeView: 'overview',
  sidebarCollapsed: false,
  paletteOpen: false,
  inputCount: 0,
  pendingTaskCount: 0,

  setBoot: (boot, error = null) => set({ boot, bootError: error }),

  hydrate: (bootstrap, settings) =>
    set({
      bootstrap,
      settings,
      sidebarCollapsed: settings['ui.sidebarCollapsed'] === true,
    }),

  setActiveView: (view) => {
    if (get().activeView === view) return;
    set({ activeView: view });
    eventBus.emit('view:changed', view);
    void getBackend()
      .settingsSet('ui.activeView', view)
      .catch((error) => {
        console.warn('[workbench] failed to persist active view', describeError(error));
      });
  },

  setPaletteOpen: (paletteOpen) => set({ paletteOpen }),

  setSidebarCollapsed: (collapsed) => {
    set({ sidebarCollapsed: collapsed });
    void saveSetting('ui.sidebarCollapsed', collapsed);
  },

  setPlugins: (plugins) => set({ plugins }),
  setPluginContributions: (pluginPanels, pluginCommands) => set({ pluginPanels, pluginCommands }),
  setInputCount: (inputCount) => set({ inputCount }),
  setPendingTaskCount: (pendingTaskCount) => set({ pendingTaskCount }),
}));

export function readAppearance(settings: Record<string, JsonValue>): AppearanceSettings {
  const rawTheme = settings['ui.theme'];
  // 默认冷灰浅色，不跟随系统；用户仍可在设置中切换跟随系统或深色。
  const theme: ThemePreference = rawTheme === 'system' || rawTheme === 'dark' ? rawTheme : 'light';
  const rawAccent = settings['ui.accent'];
  const accent: AccentName =
    rawAccent === 'cobalt' || rawAccent === 'moss' || rawAccent === 'iris' ? rawAccent : 'ember';
  const density: Density = settings['ui.density'] === 'compact' ? 'compact' : 'comfortable';
  return { theme, accent, density };
}

export function resolveTheme(theme: ThemePreference): ResolvedTheme {
  if (theme === 'light' || theme === 'dark') return theme;
  try {
    return window.matchMedia('(prefers-color-scheme: dark)').matches ? 'dark' : 'light';
  } catch {
    return 'light';
  }
}

export function applyAppearance(settings: Record<string, JsonValue>): ResolvedTheme {
  const appearance = readAppearance(settings);
  const resolved = resolveTheme(appearance.theme);
  const root = document.documentElement;
  root.dataset.wbTheme = resolved;
  root.dataset.wbAccent = appearance.accent;
  root.dataset.wbDensity = appearance.density;
  try {
    localStorage.setItem(CACHE_THEME, resolved);
    localStorage.setItem(CACHE_ACCENT, appearance.accent);
    localStorage.setItem(CACHE_DENSITY, appearance.density);
  } catch {
    // 仅影响首帧防闪烁缓存。
  }
  return resolved;
}

/** 持久化一个设置项（乐观更新；失败回滚并提示）。 */
export async function saveSetting(key: string, value: JsonValue): Promise<boolean> {
  const store = useUiStore.getState();
  const previousSettings = store.settings;
  const hadPrevious = Object.prototype.hasOwnProperty.call(previousSettings, key);
  const previousValue = previousSettings[key];
  const nextSettings = { ...previousSettings, [key]: value };
  useUiStore.setState({ settings: nextSettings });
  if (key.startsWith('ui.')) applyAppearance(nextSettings);
  try {
    await getBackend().settingsSet(key, value);
    eventBus.emit('settings:saved', { key, value });
    return true;
  } catch (error) {
    const current = useUiStore.getState().settings;
    const reverted = { ...current };
    if (hadPrevious) reverted[key] = previousValue as JsonValue;
    else delete reverted[key];
    useUiStore.setState({ settings: reverted });
    if (key.startsWith('ui.')) applyAppearance(reverted);
    toast({
      title: '设置未能保存',
      description: describeError(error),
      tone: 'danger',
    });
    return false;
  }
}

export function resolveInitialView(settings: Record<string, JsonValue>, panels: RuntimePanel[]): string {
  const saved = settings['ui.activeView'];
  if (typeof saved === 'string') {
    if (isCoreView(saved)) return saved;
    if (panels.some((panel) => panel.key === saved)) return saved;
  }
  return 'overview';
}
