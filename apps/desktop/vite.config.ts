import { fileURLToPath, URL } from 'node:url';
import { defineConfig } from 'vite';
import react from '@vitejs/plugin-react';

const host = process.env.TAURI_DEV_HOST;
const edition = process.env.VITE_WORKBENCH_EDITION === 'core' ? 'core' : 'full';
const pluginRegistryPath =
  edition === 'core' ? './src/lib/pluginRegistry.core.ts' : './src/lib/pluginRegistry.ts';

export default defineConfig({
  plugins: [react()],
  resolve: {
    // 顺序很重要：先决定使用「仅本体」还是「本体 + 插件包」的注册表，再应用通用 @ 别名。
    alias: [
      {
        find: /^@\/lib\/pluginRegistry$/,
        replacement: fileURLToPath(new URL(pluginRegistryPath, import.meta.url)),
      },
      {
        find: '@',
        replacement: fileURLToPath(new URL('./src', import.meta.url)),
      },
    ],
  },
  clearScreen: false,
  server: {
    port: 1420,
    strictPort: true,
    host: host || '127.0.0.1',
    hmr: host ? { protocol: 'ws', host, port: 1421 } : undefined,
    watch: {
      ignored: ['**/src-tauri/**'],
    },
  },
  envPrefix: ['VITE_', 'TAURI_ENV_*'],
  build: {
    target: process.env.TAURI_ENV_PLATFORM === 'windows' ? 'chrome105' : 'safari15',
    minify: process.env.TAURI_ENV_DEBUG ? false : 'oxc',
    sourcemap: Boolean(process.env.TAURI_ENV_DEBUG),
    chunkSizeWarningLimit: 1200,
  },
});
