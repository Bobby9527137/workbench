import { existsSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

export const ROOT = resolve(dirname(fileURLToPath(import.meta.url)), '..', '..');
export const TAURI_CLI = join(ROOT, 'node_modules', '@tauri-apps', 'cli', 'tauri.js');

/**
 * MSVC 的 cc-rs 编译（SQLite、ring 等）在含中文等非 ASCII 字符的目标目录下可能触发
 * cl.exe D8050。这里只在这种项目路径下自动把 CARGO_TARGET_DIR 切到系统临时目录的
 * ASCII 路径；项目路径本身是 ASCII 时保持 Cargo 默认的 target 目录。
 */
export function cargoTargetDir(env = process.env) {
  if (env.CARGO_TARGET_DIR && env.CARGO_TARGET_DIR.trim()) return env.CARGO_TARGET_DIR;
  if (/[^\x00-\x7F]/.test(ROOT)) {
    return join(tmpdir(), 'workbench-cargo-target');
  }
  return join(ROOT, 'apps', 'desktop', 'src-tauri', 'target');
}

export function withCargoEnv(baseEnv = process.env) {
  const env = { ...baseEnv };
  const targetDir = cargoTargetDir(baseEnv);
  const fallback = !baseEnv.CARGO_TARGET_DIR && /[^\x00-\x7F]/.test(ROOT);
  if (fallback) env.CARGO_TARGET_DIR = targetDir;
  const home = env.USERPROFILE || env.HOME || '';
  const cargoBin = home ? join(home, '.cargo', 'bin') : '';
  // Windows 环境变量名大小写不敏感但对象键保留原始写法（通常是 Path）；必须修改现有键，
  // 否则同时出现 Path 与 PATH 时子进程可能拿到只含 cargo 的不完整 PATH。
  const pathKey = Object.keys(env).find((key) => key.toLowerCase() === 'path') ?? 'PATH';
  const currentPath = env[pathKey] || '';
  const sep = process.platform === 'win32' ? ';' : ':';
  if (cargoBin && existsSync(cargoBin) && !currentPath.toLowerCase().split(sep).includes(cargoBin.toLowerCase())) {
    env[pathKey] = `${cargoBin}${sep}${currentPath}`;
  }
  return { env, targetDir, fallback };
}
