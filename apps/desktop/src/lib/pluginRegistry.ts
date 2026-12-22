import bundle from '../../plugins/bundle.json';

/**
 * 构建期插件发现（本体 + 插件包版）。
 *
 * 构建时由 Vite 别名切换到本文件；「仅本体」版使用 pluginRegistry.core.ts。
 * 任何放在 apps/desktop/plugins/<slug>/ 下的插件包，只要包含 plugin.json 与 index.tsx，
 * 就会被编入「本体 + 插件包」版本。清单校验、依赖校验与启用/停用生命周期由 pluginRuntime 统一处理。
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

export const WORKBENCH_EDITION: WorkbenchEdition = 'full';
export const hasBundledPlugins = true;

const bundledPluginPackSource = bundle as BundledPluginPack;

export const bundledPluginPack: BundledPluginPack = {
  id: bundledPluginPackSource.id,
  name: bundledPluginPackSource.name,
  version: bundledPluginPackSource.version,
  compatibleCore: bundledPluginPackSource.compatibleCore,
  plugins: bundledPluginPackSource.plugins.map((plugin) => ({
    id: plugin.id,
    name: plugin.name,
    version: plugin.version,
    kernel: plugin.kernel,
  })),
};

const manifestModules = import.meta.glob<unknown>('/plugins/*/plugin.json', {
  eager: true,
  import: 'default',
});

const moduleLoaders = import.meta.glob<unknown>('/plugins/*/index.tsx');

export const discoveredPackages: DiscoveredPackage[] = Object.entries(manifestModules)
  .map(([manifestPath, rawManifest]) => {
    const match = /^\/plugins\/([^/]+)\/plugin\.json$/.exec(manifestPath);
    const packageKey = match?.[1] ?? manifestPath;
    const loader = moduleLoaders[`/plugins/${packageKey}/index.tsx`];
    return {
      packageKey,
      rawManifest,
      load: loader ?? (async () => Promise.reject(new Error(`缺少入口文件 /plugins/${packageKey}/index.tsx`))),
    };
  })
  .sort((a, b) => a.packageKey.localeCompare(b.packageKey));
