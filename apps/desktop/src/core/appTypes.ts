import type { ComponentType } from 'react';
import type { PanelProps, PluginView } from '@workbench/sdk';

/** 已激活插件注册到壳层的面板。key 形如 panel:<pluginId>:<panelId>。 */
export interface RuntimePanel {
  pluginId: string;
  panelId: string;
  key: string;
  title: string;
  description?: string;
  icon?: string;
  order: number;
  component: ComponentType<PanelProps>;
}

/** 已激活插件贡献到命令面板的命令元数据；执行时由 runtime 绑定上下文。 */
export interface RuntimePluginCommand {
  id: string;
  pluginId: string;
  commandId: string;
  title: string;
  description?: string;
  keywords: string[];
  icon?: string;
}

/** 插件中心展示项：在持久化状态上叠加运行时状态与来源信息。 */
export interface PluginViewEntry extends PluginView {
  packageKey: string;
  source: 'bundled';
  invalid?: boolean;
}

export type ThemePreference = 'system' | 'light' | 'dark';
export type ResolvedTheme = 'light' | 'dark';
export type AccentName = 'ember' | 'cobalt' | 'moss' | 'iris';
export type Density = 'comfortable' | 'compact';

export interface AppearanceSettings {
  theme: ThemePreference;
  accent: AccentName;
  density: Density;
}

export const CORE_VIEWS = ['overview', 'inputs', 'data', 'plugins', 'tasks', 'logs', 'settings'] as const;
export type CoreView = (typeof CORE_VIEWS)[number];

export function isCoreView(value: string): value is CoreView {
  return (CORE_VIEWS as readonly string[]).includes(value);
}
