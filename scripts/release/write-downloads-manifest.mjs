#!/usr/bin/env node
/**
 * 在 release/ 目录生成 downloads.json：
 * - 两种下载方式：core-only（仅本体）与 with-plugins（本体 + 插件包）
 * - 本体版本与插件包版本分开列出，说明适用本体范围
 * - 逐文件 SHA-256 与字节数，供下载页 / Release 说明 / 校验脚本使用
 */
import { createHash } from 'node:crypto';
import { readFileSync, readdirSync, statSync, writeFileSync, existsSync } from 'node:fs';
import { join } from 'node:path';
import { loadReleaseConfig, parseArtifactName } from '../lib/release-config.mjs';

function parseArgs(argv) {
  const args = { dir: 'release', strict: false };
  for (let index = 0; index < argv.length; index += 1) {
    const key = argv[index];
    if (key === '--strict') args.strict = true;
    else if (key.startsWith('--')) {
      args[key.slice(2)] = argv[index + 1];
      index += 1;
    }
  }
  return args;
}

const args = parseArgs(process.argv.slice(2));
const dir = args.dir;
if (!existsSync(dir)) {
  console.error(`发布目录不存在：${dir}`);
  process.exit(1);
}

const config = loadReleaseConfig();
if (!config.ok) {
  console.error(config.errors.join('\n'));
  process.exit(1);
}

const assets = [];
const unknownWorkbenchFiles = [];
for (const name of readdirSync(dir).sort()) {
  if (!name.startsWith('Workbench_')) continue;
  const parsed = parseArtifactName(name);
  if (!parsed) {
    unknownWorkbenchFiles.push(name);
    continue;
  }
  if (parsed.coreVersion !== config.coreVersion) {
    console.warn(`跳过核心版本不匹配的产物：${name}`);
    continue;
  }
  if (parsed.edition === 'full' && parsed.pluginPackVersion !== config.pluginPack.version) {
    console.warn(`跳过插件包版本不匹配的产物：${name}`);
    continue;
  }
  const fullPath = join(dir, name);
  const bytes = readFileSync(fullPath);
  assets.push({
    edition: parsed.edition,
    platform: parsed.platform,
    arch: parsed.arch,
    kind: parsed.kind,
    file: name,
    bytes: statSync(fullPath).size,
    sha256: createHash('sha256').update(bytes).digest('hex'),
  });
}

function sortAssets(a, b) {
  const order = { windows: 0, macos: 1 };
  return (
    (order[a.platform] ?? 9) - (order[b.platform] ?? 9) ||
    a.arch.localeCompare(b.arch) ||
    a.kind.localeCompare(b.kind)
  );
}

const downloads = [
  {
    edition: 'core-only',
    title: '仅下载本体',
    description: '只包含 Workbench 壳层、设计系统与内核（无内置插件）。适合只需要底座或自行分发插件的场景。',
    appVersion: config.coreVersion,
    pluginPackVersion: null,
    compatibleCore: null,
    assets: assets.filter((asset) => asset.edition === 'core').sort(sortAssets),
  },
  {
    edition: 'with-plugins',
    title: '本体 + 插件包',
    description: `包含 Workbench v${config.coreVersion} 本体与内置插件包 v${config.pluginPack.version}（${config.pluginPack.name}）。`,
    appVersion: config.coreVersion,
    pluginPackVersion: config.pluginPack.version,
    compatibleCore: config.pluginPack.compatibleCore,
    assets: assets.filter((asset) => asset.edition === 'full').sort(sortAssets),
  },
];

if (args.strict) {
  const expected = [
    ['core', 'windows', 'x64'],
    ['full', 'windows', 'x64'],
    ['core', 'macos', 'aarch64'],
    ['full', 'macos', 'aarch64'],
    ['core', 'macos', 'x64'],
    ['full', 'macos', 'x64'],
  ];
  const missing = expected.filter(([edition, platform, arch]) => {
    if (platform === 'macos') {
      const list = assets.filter((asset) => asset.edition === edition && asset.platform === 'macos' && asset.arch === arch);
      return !list.some((asset) => asset.kind === 'dmg') || !list.some((asset) => asset.kind === 'app-zip');
    }
    return !assets.some((asset) => asset.edition === edition && asset.platform === platform && asset.arch === arch);
  });
  if (missing.length > 0) {
    console.error('缺少发布产物：', missing.map((item) => item.join('/')).join(', '));
    process.exit(1);
  }
  if (unknownWorkbenchFiles.length > 0) {
    console.error('存在未按命名规范生成的 Workbench 产物：', unknownWorkbenchFiles.join(', '));
    process.exit(1);
  }
}

const manifest = {
  schema: 1,
  generatedAt: new Date().toISOString(),
  core: {
    name: 'Workbench',
    version: config.coreVersion,
    kernelVersion: config.kernelVersion,
    compatiblePluginsRange: config.pluginPack.compatibleCore,
  },
  pluginPack: {
    id: config.pluginPack.id,
    name: config.pluginPack.name,
    version: config.pluginPack.version,
    compatibleCore: config.pluginPack.compatibleCore,
    plugins: config.plugins.map(({ id, name, version, kernel }) => ({ id, name, version, kernel })),
  },
  downloads,
};

const target = join(dir, 'downloads.json');
writeFileSync(target, `${JSON.stringify(manifest, null, 2)}\n`);
console.log(`✓ 已生成 ${target}`);
for (const download of downloads) {
  console.log(`  · ${download.title}：本体 v${download.appVersion}${download.pluginPackVersion ? ` / 插件包 v${download.pluginPackVersion}` : ''} · ${download.assets.length} 个产物`);
}
