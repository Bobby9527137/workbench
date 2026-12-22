#!/usr/bin/env node
/**
 * 本地构建单个发行版本：
 *   node scripts/release/build-desktop.mjs --edition core   # 仅本体
 *   node scripts/release/build-desktop.mjs --edition full   # 本体 + 内置插件包
 * Windows 会额外把 NSIS 安装包按规范文件名复制到 release/；macOS 只构建 .app（DMG / ZIP 由 Release 工作流生成）。
 */
import { spawnSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import { copyFileSync, existsSync, mkdirSync, readdirSync, readFileSync, statSync } from 'node:fs';
import { join } from 'node:path';
import { ROOT, withCargoEnv } from '../lib/project.mjs';
import { artifactName, loadReleaseConfig, normalizeEdition } from '../lib/release-config.mjs';

function parseArgs(argv) {
  const args = { edition: 'full' };
  for (let index = 0; index < argv.length; index += 1) {
    if (argv[index] === '--edition') {
      args.edition = argv[index + 1];
      index += 1;
    }
  }
  return args;
}

const parsed = parseArgs(process.argv.slice(2));
let edition;
try {
  edition = normalizeEdition(parsed.edition);
} catch (error) {
  console.error(error.message);
  process.exit(2);
}
const config = loadReleaseConfig();
if (!config.ok) {
  console.error(config.errors.join('\n'));
  process.exit(1);
}

const frontendEdition = edition === 'core' ? 'core' : 'full';
const baseEnv = {
  ...process.env,
  VITE_WORKBENCH_EDITION: frontendEdition,
  WORKBENCH_EDITION: frontendEdition,
};
const { env } = withCargoEnv(baseEnv);
const bundleTarget = process.platform === 'win32' ? 'nsis' : 'app';

console.log(`[workbench] 构建发行版：${edition === 'core' ? '仅本体' : `本体 + 插件包 v${config.pluginPack.version}`}`);
console.log(`[workbench] 本体 v${config.coreVersion} · 内核契约 ${config.kernelVersion} · 架构 ${process.arch}`);
const result = spawnSync(process.execPath, [join(ROOT, 'scripts', 'run-tauri.mjs'), 'build', '--bundles', bundleTarget], {
  cwd: ROOT,
  env,
  stdio: 'inherit',
});
if (result.status !== 0) process.exit(result.status ?? 1);

const targetDir = env.CARGO_TARGET_DIR || join(ROOT, 'apps', 'desktop', 'src-tauri', 'target');
if (process.platform !== 'win32') {
  console.log(`[workbench] macOS .app 已在 ${join(targetDir, 'release', 'bundle', 'macos')} 生成；DMG / ZIP 由 Release 工作流签名并打包。`);
  process.exit(0);
}

const bundleDir = join(targetDir, 'release', 'bundle', 'nsis');
if (!existsSync(bundleDir)) {
  console.error(`未找到 NSIS 输出目录：${bundleDir}`);
  process.exit(1);
}
const installer = readdirSync(bundleDir)
  .filter((name) => name.toLowerCase().endsWith('.exe') && name.startsWith(`Workbench_${config.coreVersion}_`))
  .sort((a, b) => statSync(join(bundleDir, b)).mtimeMs - statSync(join(bundleDir, a)).mtimeMs)[0];
if (!installer) {
  console.error(`未找到 Workbench_${config.coreVersion} 的 NSIS 安装包：${bundleDir}`);
  process.exit(1);
}
const name = artifactName({
  edition,
  pluginPack: config.pluginPack,
  coreVersion: config.coreVersion,
  kind: 'windows-installer',
  arch: process.arch === 'arm64' ? 'aarch64' : 'x64',
});
const releaseDir = join(ROOT, 'release');
mkdirSync(releaseDir, { recursive: true });
const target = join(releaseDir, name);
copyFileSync(join(bundleDir, installer), target);
const hash = createHash('sha256').update(readFileSync(target)).digest('hex');
console.log(`✓ 已生成 ${name}（${statSync(target).size} bytes，sha256 ${hash}）`);
console.log(`  位置：${target}`);
