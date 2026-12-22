#!/usr/bin/env node
/**
 * 把 release/ 目录中的安装包镜像发布到 GitCode Releases。
 * 需要环境变量：
 *   GITCODE_TOKEN   个人访问令牌（通过 PRIVATE-TOKEN 头传递）
 *   GITCODE_REPO    owner/repo
 *   GITCODE_REF     标签名（如 v0.1.0），默认读取 GITHUB_REF_NAME
 * 可选：
 *   GITCODE_API_BASE        默认 https://api.gitcode.com/api/v5
 *   GITCODE_RELEASE_DIR     默认 ./release
 *   GITCODE_BODY_FILE       发布说明文件；默认自动生成
 *   GITCODE_RELEASE_NAME    默认 Workbench <tag>
 *
 * 流程对应 GitCode OpenAPI v5：
 *   - 创建 Release：POST /repos/:owner/:repo/releases
 *   - 查询 Release：GET  /repos/:owner/:repo/releases/tags/:tag
 *   - 获取附件上传地址：GET /repos/:owner/:repo/releases/:tag/upload_url?file_name=...
 *   - 上传附件：PUT 返回的 url，携带返回的 headers
 * 文档：https://docs.gitcode.com/docs/apis/
 */
import { existsSync, readdirSync, readFileSync, statSync } from 'node:fs';
import { join, resolve } from 'node:path';

const token = process.env.GITCODE_TOKEN?.trim();
const repo = process.env.GITCODE_REPO?.trim();
const tag = (process.env.GITCODE_REF ?? process.env.GITHUB_REF_NAME ?? '').trim();
const base = (process.env.GITCODE_API_BASE?.trim() || 'https://api.gitcode.com/api/v5').replace(/\/+$/, '');
const releaseDir = resolve(process.env.GITCODE_RELEASE_DIR ?? 'release');
const releaseName = process.env.GITCODE_RELEASE_NAME?.trim() || `Workbench ${tag}`;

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
  'PRIVATE-TOKEN': token,
  Accept: 'application/json',
  'Content-Type': 'application/json',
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
    const error = new Error(
      `GitCode API ${response.status} ${path}: ${
        typeof payload === 'string' ? payload.slice(0, 300) : JSON.stringify(payload).slice(0, 300)
      }`,
    );
    error.status = response.status;
    throw error;
  }
  return payload;
}

const bodyFile = process.env.GITCODE_BODY_FILE;
const downloadsPath = resolve(releaseDir, 'downloads.json');
let editionLines = [
  '- 下载方式一 · 仅本体：文件名带 `_core-only_`',
  '- 下载方式二 · 本体 + 插件包：文件名带 `_with-plugins_<插件包版本>_`',
  '- 本体版本与插件包版本独立，插件包仅适用于其声明的本体版本范围',
];
if (existsSync(downloadsPath)) {
  try {
    const manifest = JSON.parse(readFileSync(downloadsPath, 'utf8'));
    editionLines = [
      `- 本体版本：v${manifest.core?.version ?? '?'}（内核契约 ${manifest.core?.kernelVersion ?? '?'}）`,
      ...(manifest.downloads ?? []).map((item) =>
        item.edition === 'core-only'
          ? `- 仅下载本体（v${item.appVersion}）：Windows / macOS 文件名带 \`_core-only_\``
          : `- 本体 + 插件包（本体 v${item.appVersion} + 插件包 v${item.pluginPackVersion}，适用本体 ${item.compatibleCore}）：文件名带 \`_with-plugins_${item.pluginPackVersion}_\``,
      ),
    ];
  } catch {
    // 清单损坏时退回通用说明。
  }
}
const body =
  bodyFile && existsSync(bodyFile)
    ? readFileSync(bodyFile, 'utf8')
    : [
        `Workbench ${tag} 安装包镜像发布。`,
        '',
        ...editionLines,
        '- Windows x64：下载对应版本的 `*_windows-x64-setup.exe` 双击安装（未配置商业代码签名，SmartScreen 提示时选择“更多信息 → 仍要运行”）',
        '- macOS Apple Silicon：下载对应版本的 `*_macos-aarch64.dmg` 或 `.app.zip`，首次启动请参考仓库 docs/install-macos.md',
        '- macOS Intel：下载对应版本的 `*_macos-x64.dmg` 或 `.app.zip`',
        '- 版本与下载清单：`downloads.json`；校验文件：`SHA256SUMS.txt`',
        '',
        '本 Release 由 GitHub Actions 在 GitHub Release 发布后自动镜像。',
      ].join('\n');

let release;
try {
  const found = await api(`/repos/${repo}/releases/tags/${encodeURIComponent(tag)}`);
  release = found && typeof found === 'object' && !Array.isArray(found) ? found : null;
  if (!release) {
    // 某些 GitCode 版本返回 200 + 空对象 / 数组表示不存在，再查一次单个 Release 接口。
    release = await api(`/repos/${repo}/releases/${encodeURIComponent(tag)}`).catch(() => null);
  }
} catch (error) {
  if (error.status !== 404) throw error;
}

if (!release) {
  release = await api(`/repos/${repo}/releases`, {
    method: 'POST',
    body: JSON.stringify({
      tag_name: tag,
      name: releaseName,
      body,
      release_status: 'latest',
    }),
  });
  console.log(`已在 GitCode 创建 Release：${tag}`);
} else {
  console.log(`GitCode Release 已存在，继续补充附件：${tag}`);
}
if (!release || typeof release !== 'object') {
  console.error('GitCode Release 响应格式异常：', JSON.stringify(release).slice(0, 300));
  process.exit(1);
}

const existingAssets = new Set(
  (Array.isArray(release.assets) ? release.assets : [])
    .map((asset) => asset?.name ?? asset?.file_name)
    .filter(Boolean),
);
const files = readdirSync(releaseDir)
  .filter((name) => statSync(join(releaseDir, name)).isFile())
  .sort();

for (const name of files) {
  if (existingAssets.has(name)) {
    console.log(`  跳过已存在的附件：${name}`);
    continue;
  }
  const upload = await api(
    `/repos/${repo}/releases/${encodeURIComponent(tag)}/upload_url?file_name=${encodeURIComponent(name)}`,
  );
  if (!upload?.url) {
    console.error(`获取 ${name} 的附件上传地址失败：`, JSON.stringify(upload).slice(0, 300));
    process.exit(1);
  }
  const buffer = readFileSync(join(releaseDir, name));
  const putHeaders = { ...(upload.headers ?? {}), 'User-Agent': 'workbench-release-mirror' };
  const put = await fetch(upload.url, { method: 'PUT', headers: putHeaders, body: buffer });
  if (!put.ok) {
    const text = await put.text().catch(() => '');
    console.error(`上传 ${name} 失败（${put.status}）：${text.slice(0, 300)}`);
    process.exit(1);
  }
  console.log(`  已上传：${name}（${buffer.length} 字节）`);
}

console.log('GitCode Release 镜像完成。');
