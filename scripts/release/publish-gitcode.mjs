#!/usr/bin/env node
/**
 * 把 release/ 目录中的安装包镜像发布到 GitCode Releases。
 * 需要环境变量：
 *   GITCODE_TOKEN   具有仓库写权限的访问令牌
 *   GITCODE_REPO    owner/repo
 *   GITCODE_REF     标签名（如 v0.1.0），默认读取 GITHUB_REF_NAME
 * 可选：
 *   GITCODE_API_BASE        默认 https://api.gitcode.com/api/v5
 *   GITCODE_RELEASE_DIR     默认 ./release
 *   GITCODE_BODY_FILE       发布说明文件；默认自动生成
 *
 * 说明：GitCode 的 OpenAPI 可能随站点版本调整；如你的实例端点不同，可通过
 * GITCODE_API_BASE 指向兼容网关，或按 docs/release.md 的手动上传步骤处理。
 */
import { existsSync, readdirSync, readFileSync, statSync } from 'node:fs';
import { basename, join, resolve } from 'node:path';

const token = process.env.GITCODE_TOKEN?.trim();
const repo = process.env.GITCODE_REPO?.trim();
const tag = (process.env.GITCODE_REF ?? process.env.GITHUB_REF_NAME ?? '').trim();
const base = (process.env.GITCODE_API_BASE?.trim() || 'https://api.gitcode.com/api/v5').replace(/\/+$/, '');
const releaseDir = resolve(process.env.GITCODE_RELEASE_DIR ?? 'release');

if (!token || !repo) {
  console.log('跳过 GitCode 发布：未配置 GITCODE_TOKEN 或 GITCODE_REPO。');
  process.exit(0);
}
if (!tag) {
  console.error('缺少标签名：请设置 GITCODE_REF 或 GITHUB_REF_NAME。');
  process.exit(1);
}
if (!existsSync(releaseDir)) {
  console.error(`未找到发布产物目录：${releaseDir}`);
  process.exit(1);
}

const headers = {
  Authorization: `Bearer ${token}`,
  Accept: 'application/json',
  'User-Agent': 'workbench-release-mirror',
};

async function api(path, init = {}) {
  const response = await fetch(`${base}${path}`, {
    ...init,
    headers: { ...headers, ...(init.headers ?? {}) },
  });
  const text = await response.text();
  let payload = null;
  try {
    payload = text ? JSON.parse(text) : null;
  } catch {
    payload = text;
  }
  if (!response.ok) {
    const error = new Error(`GitCode API ${response.status} ${path}: ${typeof payload === 'string' ? payload.slice(0, 300) : JSON.stringify(payload)?.slice(0, 300)}`);
    error.status = response.status;
    throw error;
  }
  return payload;
}

const bodyFile = process.env.GITCODE_BODY_FILE;
const body = bodyFile && existsSync(bodyFile)
  ? readFileSync(bodyFile, 'utf8')
  : [
      `Workbench ${tag} 安装包镜像发布。`,
      '',
      '- Windows x64：下载 `*_windows-x64-setup.exe` 双击安装',
      '- macOS Apple Silicon：下载 `*_macos-aarch64.dmg`，首次启动请参考仓库 docs/install-macos.md',
      '- macOS Intel：下载 `*_macos-x64.dmg`',
      '- 校验文件：`SHA256SUMS.txt`',
      '',
      '本 Release 由 GitHub Actions 在发布 GitHub Release 后自动镜像。',
    ].join('\n');

let release;
try {
  release = await api(`/repos/${repo}/releases/tags/${encodeURIComponent(tag)}`);
} catch (error) {
  if (error.status !== 404) throw error;
}

if (!release) {
  release = await api(`/repos/${repo}/releases`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({
      tag_name: tag,
      name: `Workbench ${tag}`,
      body,
      draft: false,
      prerelease: false,
    }),
  });
  console.log(`已在 GitCode 创建 Release：${tag}`);
} else {
  console.log(`GitCode Release 已存在，继续补充附件：${tag}`);
}

const releaseId = release?.id ?? release?.release_id;
if (!releaseId) {
  console.error('GitCode 响应中缺少 release id，无法上传附件。响应：', JSON.stringify(release).slice(0, 300));
  process.exit(1);
}

const existingAssets = new Set(
  (Array.isArray(release.assets) ? release.assets : []).map((asset) => asset.name ?? asset.file_name).filter(Boolean),
);
const files = readdirSync(releaseDir)
  .filter((name) => statSync(join(releaseDir, name)).isFile() && name !== 'SHA256SUMS.txt')
  .concat(existsSync(join(releaseDir, 'SHA256SUMS.txt')) ? ['SHA256SUMS.txt'] : []);

for (const name of files) {
  if (existingAssets.has(name)) {
    console.log(`  跳过已存在的附件：${name}`);
    continue;
  }
  const buffer = readFileSync(join(releaseDir, name));
  const form = new FormData();
  form.append('file', new Blob([buffer]), basename(name));
  await api(`/repos/${repo}/releases/${releaseId}/assets?name=${encodeURIComponent(name)}`, {
    method: 'POST',
    body: form,
  });
  console.log(`  已上传：${name}（${buffer.length} 字节）`);
}

console.log('GitCode Release 镜像完成。');
