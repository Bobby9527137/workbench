#!/usr/bin/env node
/** 统一 Tauri CLI 入口：参数原样透传，并处理 Rust 工具链查找与非 ASCII 路径目标目录。 */
import { spawnSync } from 'node:child_process';
import { existsSync } from 'node:fs';
import { join } from 'node:path';
import { ROOT, TAURI_CLI, withCargoEnv } from './lib/project.mjs';

const args = process.argv.slice(2);
if (args.length === 0 || args[0] === '--help' || args[0] === '-h') {
  console.log(`Workbench Tauri CLI 包装器

用法：
  npm run tauri -- <tauri 参数>
  npm run desktop:dev                      启动 Tauri 开发窗口（需要 Rust 工具链）
  npm run desktop:build                    构建 Windows NSIS 安装包

示例：
  npm run tauri -- build --bundles nsis
  npm run tauri -- build --bundles app

说明：
  - Tauri CLI 位于 node_modules/@tauri-apps/cli；
  - 若项目路径包含中文等非 ASCII 字符，会自动把 CARGO_TARGET_DIR 指向系统临时目录，
    避免 MSVC 在中文输出路径下出现 cl.exe D8050；构建产物会位于该目标目录的 release/bundle 下。`);
  process.exit(0);
}

if (!existsSync(TAURI_CLI)) {
  console.error('未找到 @tauri-apps/cli，请先在仓库根目录运行 npm install。');
  process.exit(1);
}

const { env, targetDir, fallback } = withCargoEnv(process.env);
if (fallback) {
  console.log(`[workbench] 项目路径包含非 ASCII 字符，使用 CARGO_TARGET_DIR=${targetDir}`);
}

const result = spawnSync(process.execPath, [TAURI_CLI, ...args], {
  cwd: join(ROOT, 'apps', 'desktop'),
  env,
  stdio: 'inherit',
});

if (result.error) {
  console.error(`无法启动 Tauri CLI：${result.error.message}`);
  process.exit(1);
}
process.exit(result.status ?? 1);
