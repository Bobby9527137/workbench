/**
 * 构建期插件发现：任何放在 apps/desktop/plugins/<slug>/ 下的插件包，
 * 只要包含 plugin.json 与 index.tsx，就会被 Vite 自动编入宿主。
 * 清单校验、依赖校验与启用/停用生命周期由 pluginRuntime 统一处理。
 */
export interface DiscoveredPackage {
  packageKey: string;
  rawManifest: unknown;
  load: () => Promise<unknown>;
}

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
