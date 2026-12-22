/**
 * 构建期插件发现（仅本体版）。
 *
 * 该文件在 VITE_WORKBENCH_EDITION=core 时由 Vite 别名替换 pluginRegistry.ts；
 * 不包含任何内置插件，插件中心显示「仅本体」版。
 */
export interface DiscoveredPackage {
  packageKey: string;
  rawManifest: unknown;
  load: () => Promise<unknown>;
}

export interface BundledPluginInfo {
  id: string;
  name: string;
  version: string;
  kernel: string;
}

export interface BundledPluginPack {
  id: string;
  name: string;
  version: string;
  compatibleCore: string;
  plugins: BundledPluginInfo[];
}

export type WorkbenchEdition = 'core' | 'full';

export const WORKBENCH_EDITION: WorkbenchEdition = 'core';
export const hasBundledPlugins = false;
export const bundledPluginPack: BundledPluginPack | null = null;
export const discoveredPackages: DiscoveredPackage[] = [];
