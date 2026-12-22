/**
 * 发布版本与插件包元数据：本体版本与插件包版本是两条独立版本线。
 * 本模块只读取仓库内的版本声明并校验一致性，不访问网络。
 */
import { existsSync, readFileSync, readdirSync } from 'node:fs';
import { join } from 'node:path';
import { ROOT } from './project.mjs';

const SEMVER_RE = /^\d+\.\d+\.\d+(?:-[0-9A-Za-z.-]+)?$/;

function readJson(file) {
  return JSON.parse(readFileSync(file, 'utf8'));
}

function readText(file) {
  return readFileSync(file, 'utf8');
}

function extractKernelVersion(file, pattern) {
  const match = readText(file).match(pattern);
  return match?.[1] ?? null;
}

export function loadReleaseConfig(root = ROOT) {
  const errors = [];
  const pkg = readJson(join(root, 'package.json'));
  const desktopPkg = readJson(join(root, 'apps/desktop/package.json'));
  const sdkPkg = readJson(join(root, 'packages/sdk/package.json'));
  const uiPkg = readJson(join(root, 'packages/ui/package.json'));
  const tauriConf = readJson(join(root, 'apps/desktop/src-tauri/tauri.conf.json'));
  const cargoToml = readText(join(root, 'apps/desktop/src-tauri/Cargo.toml'));
  const cargoVersion = cargoToml.match(/^version = "([^"]+)"/m)?.[1] ?? null;
  const coreVersion = pkg.version;

  if (!SEMVER_RE.test(coreVersion)) errors.push(`本体版本不是合法 semver：${coreVersion}`);
  for (const [label, value] of [
    ['apps/desktop/package.json', desktopPkg.version],
    ['packages/sdk/package.json', sdkPkg.version],
    ['packages/ui/package.json', uiPkg.version],
    ['src-tauri/tauri.conf.json', tauriConf.version],
    ['src-tauri/Cargo.toml', cargoVersion],
  ]) {
    if (value !== coreVersion) errors.push(`${label} 版本 ${value} 与根目录本体版本 ${coreVersion} 不一致`);
  }

  const sdkKernel = extractKernelVersion(
    join(root, 'packages/sdk/src/manifest.ts'),
    /export const KERNEL_VERSION = '([^']+)'/,
  );
  const rustKernel = extractKernelVersion(
    join(root, 'apps/desktop/src-tauri/src/state.rs'),
    /pub const KERNEL_VERSION: &str = "([^"]+)"/,
  );
  if (!sdkKernel || !rustKernel) errors.push('无法读取内核契约版本（SDK 或 Rust）');
  if (sdkKernel && rustKernel && sdkKernel !== rustKernel) {
    errors.push(`SDK 内核版本 ${sdkKernel} 与 Rust 内核版本 ${rustKernel} 不一致`);
  }

  const bundlePath = join(root, 'apps/desktop/plugins/bundle.json');
  const pluginPack = existsSync(bundlePath) ? readJson(bundlePath) : null;
  if (!pluginPack) {
    errors.push('缺少 apps/desktop/plugins/bundle.json（插件包版本与兼容范围）');
  } else {
    if (!SEMVER_RE.test(pluginPack.version ?? '')) errors.push(`插件包版本不是合法 semver：${pluginPack.version}`);
    if (pluginPack.version === coreVersion) errors.push('插件包版本必须与本体版本独立（当前两者相同）');
    if (typeof pluginPack.compatibleCore !== 'string' || !pluginPack.compatibleCore.trim()) {
      errors.push('插件包缺少 compatibleCore 兼容范围');
    }
    if (!Array.isArray(pluginPack.plugins) || pluginPack.plugins.length === 0) {
      errors.push('插件包 plugins 列表不能为空');
    }
  }

  const pluginsDir = join(root, 'apps/desktop/plugins');
  const actualManifests = new Map();
  if (existsSync(pluginsDir)) {
    for (const entry of readdirSync(pluginsDir, { withFileTypes: true })) {
      if (!entry.isDirectory()) continue;
      const manifestPath = join(pluginsDir, entry.name, 'plugin.json');
      if (!existsSync(manifestPath)) continue;
      const manifest = readJson(manifestPath);
      actualManifests.set(manifest.id, { manifest, manifestPath: `apps/desktop/plugins/${entry.name}/plugin.json` });
    }
  }

  const plugins = [];
  if (pluginPack && Array.isArray(pluginPack.plugins)) {
    const listedIds = new Set();
    for (const listed of pluginPack.plugins) {
      const actual = actualManifests.get(listed.id);
      listedIds.add(listed.id);
      if (!actual) {
        errors.push(`插件包列出的 ${listed.id} 在 plugins/ 中没有对应清单`);
        continue;
      }
      const manifest = actual.manifest;
      if (listed.version !== manifest.version) {
        errors.push(`插件包记录 ${listed.id} 版本 ${listed.version} 与清单 ${manifest.version} 不一致`);
      }
      if (listed.name !== manifest.name) {
        errors.push(`插件包记录 ${listed.id} 名称与清单不一致`);
      }
      if (manifest.kernel !== pluginPack.compatibleCore) {
        errors.push(`插件 ${listed.id} 的 kernel 范围 ${manifest.kernel} 与插件包 compatibleCore ${pluginPack.compatibleCore} 不一致`);
      }
      if (listed.kernel && listed.kernel !== manifest.kernel) {
        errors.push(`插件包记录 ${listed.id} 的 kernel 范围 ${listed.kernel} 与清单 ${manifest.kernel} 不一致`);
      }
      plugins.push({
        id: manifest.id,
        name: manifest.name,
        version: manifest.version,
        kernel: manifest.kernel,
        manifest: actual.manifestPath,
      });
    }
    for (const id of actualManifests.keys()) {
      if (!listedIds.has(id)) errors.push(`插件目录中的 ${id} 未列入插件包 bundle.json`);
    }
  }

  return {
    root,
    coreVersion,
    kernelVersion: sdkKernel,
    pluginPack,
    plugins,
    errors,
    ok: errors.length === 0,
  };
}

/** 构建/产物标识：本体版与带插件版使用不同的后缀。 */
export function editionTag(edition, pluginPack) {
  if (edition === 'core') return 'core-only';
  if (edition === 'full') return `with-plugins_${pluginPack.version}`;
  throw new Error(`未知发行版本：${edition}`);
}

export function normalizeEdition(value) {
  if (value === 'core' || value === 'core-only') return 'core';
  if (value === 'full' || value === 'with-plugins') return 'full';
  throw new Error(`未知发行类型：${value}（应为 core 或 full）`);
}

export function normalizeArch(value) {
  const raw = String(value ?? '').trim().toLowerCase();
  if (raw === 'x64' || raw === 'x86_64' || raw === 'amd64' || raw === 'macos-x64' || raw === 'intel') return 'x64';
  if (raw === 'aarch64' || raw === 'arm64' || raw === 'macos-aarch64') return 'aarch64';
  throw new Error(`未知架构：${value}`);
}

export function artifactName({ edition, pluginPack, coreVersion, kind, arch }) {
  const normalizedEdition = normalizeEdition(edition);
  const tag = editionTag(normalizedEdition, pluginPack);
  const normalizedArch = normalizeArch(arch);
  if (kind === 'windows-installer') {
    return `Workbench_${coreVersion}_${tag}_windows-${normalizedArch}-setup.exe`;
  }
  if (kind === 'macos-dmg') {
    return `Workbench_${coreVersion}_${tag}_macos-${normalizedArch}.dmg`;
  }
  if (kind === 'macos-zip') {
    return `Workbench_${coreVersion}_${tag}_macos-${normalizedArch}.app.zip`;
  }
  throw new Error(`未知产物类型：${kind}`);
}

/** 产物文件名解析：供 downloads.json 生成与测试校验使用。 */
export function parseArtifactName(name) {
  const pattern =
    /^Workbench_(\d+\.\d+\.\d+)_(core-only|with-plugins_(\d+\.\d+\.\d+))_(windows-(x64|aarch64)-setup\.exe|macos-(x64|aarch64)\.(dmg|app\.zip))$/;
  const match = pattern.exec(name);
  if (!match) return null;
  const [, coreVersion, tag, pluginPackVersion, filePart, winArch, macArch, macKind] = match;
  const edition = tag === 'core-only' ? 'core' : 'full';
  if (filePart.startsWith('windows-')) {
    return {
      edition,
      coreVersion,
      pluginPackVersion: edition === 'full' ? pluginPackVersion : null,
      platform: 'windows',
      arch: winArch,
      kind: 'installer',
      file: name,
    };
  }
  return {
    edition,
    coreVersion,
    pluginPackVersion: edition === 'full' ? pluginPackVersion : null,
    platform: 'macos',
    arch: macArch,
    kind: macKind === 'dmg' ? 'dmg' : 'app-zip',
    file: name,
  };
}
