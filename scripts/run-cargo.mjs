#!/usr/bin/env node
/** 统一 Cargo 入口：自动补齐 ~/.cargo/bin，并在非 ASCII 项目路径下使用 ASCII 目标目录。 */
import { spawnSync } from 'node:child_process';
import { ROOT, withCargoEnv } from './lib/project.mjs';

const args = process.argv.slice(2);
if (args.length === 0 || args.includes('--help') || args.includes('-h')) {
  console.log('用法：npm run cargo -- <cargo 子命令与参数>');
  console.log('示例：npm run cargo -- test --manifest-path apps/desktop/src-tauri/Cargo.toml');
  process.exit(0);
}

const { env, targetDir, fallback } = withCargoEnv(process.env);
if (fallback) {
  console.log(`[workbench] 项目路径包含非 ASCII 字符，使用 CARGO_TARGET_DIR=${targetDir}`);
}

const result = spawnSync('cargo', args, {
  cwd: ROOT,
  env,
  stdio: 'inherit',
  shell: process.platform === 'win32',
});

if (result.error) {
  console.error(`无法启动 cargo：${result.error.message}`);
  console.error('请先安装 Rust 工具链（https://rustup.rs），然后重新打开终端。');
  process.exit(1);
}
process.exit(result.status ?? 1);
