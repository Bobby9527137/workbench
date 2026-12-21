#!/usr/bin/env node
/**
 * 在 GitCode 创建公开仓库（如尚不存在）。
 * 需要环境变量：
 *   GITCODE_TOKEN  个人访问令牌（PRIVATE-TOKEN）
 *   GITCODE_REPO   owner/repo；owner 可以是个人命名空间 path 或组织 path
 * 可选：
 *   GITCODE_API_BASE  默认 https://api.gitcode.com/api/v5
 *   GITCODE_REPO_DESCRIPTION
 *   GITCODE_DEFAULT_BRANCH  默认 main
 *
 * 文档：https://docs.gitcode.com/docs/apis/post-api-v-5-orgs-org-repos
 * 注意：GitCode 创建仓库接口以组织 / 命名空间路径为 :org；个人账号通常使用自己的
 * 命名空间 path 作为 :org。若令牌无权在该命名空间建库，脚本会输出服务端错误并以非零退出。
 */

const token = process.env.GITCODE_TOKEN?.trim();
const repo = process.env.GITCODE_REPO?.trim();
const base = (process.env.GITCODE_API_BASE?.trim() || 'https://api.gitcode.com/api/v5').replace(/\/+$/, '');
const description =
  process.env.GITCODE_REPO_DESCRIPTION?.trim() ||
  'Local-first, plugin-based desktop workbench foundation (Tauri 2 · Rust · React · TypeScript)';
const defaultBranch = process.env.GITCODE_DEFAULT_BRANCH?.trim() || 'main';

if (!token || !repo) {
  console.log('跳过 GitCode 建库：未配置 GITCODE_TOKEN 或 GITCODE_REPO。');
  process.exit(0);
}
const [owner, name, ...rest] = repo.split('/');
if (!owner || !name || rest.length > 0) {
  console.error(`GITCODE_REPO 必须是 owner/repo 形式，当前为：${repo}`);
  process.exit(1);
}

const headers = {
  'PRIVATE-TOKEN': token,
  Accept: 'application/json',
  'Content-Type': 'application/json',
  'User-Agent': 'workbench-release-mirror',
};

async function request(path, init = {}) {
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
  return { response, payload };
}

const existing = await request(`/repos/${repo}`);
if (existing.response.ok) {
  const visibility = existing.payload?.public === 1 ? '公开' : existing.payload?.public === 0 ? '私有' : '未知可见性';
  console.log(`GitCode 仓库已存在：${repo}（${visibility}）`);
  process.exit(0);
}
if (existing.response.status !== 404) {
  // 409 / 403 等可能是已存在但当前令牌无读取权限，继续交由创建接口给出明确错误。
  console.log(`读取 GitCode 仓库返回 ${existing.response.status}，尝试创建：${JSON.stringify(existing.payload).slice(0, 180)}`);
}

const created = await request(`/orgs/${encodeURIComponent(owner)}/repos`, {
  method: 'POST',
  body: JSON.stringify({
    name,
    path: name,
    description,
    public: 1,
    auto_init: false,
    default_branch: defaultBranch,
    has_issues: true,
    has_wiki: false,
    can_comment: true,
    repository_type: 'code',
  }),
});
if (created.response.ok) {
  const info = created.payload ?? {};
  console.log(`已在 GitCode 创建公开仓库：${info.full_name ?? info.path ?? repo}（${info.url ?? ''}）`);
  process.exit(0);
}
if (created.response.status === 409) {
  console.log(`GitCode 仓库 ${repo} 已存在（409），继续。`);
  process.exit(0);
}
console.error(
  `GitCode 建库失败（${created.response.status}）：${
    typeof created.payload === 'string' ? created.payload.slice(0, 300) : JSON.stringify(created.payload).slice(0, 300)
  }`,
);
console.error('请确认 GITCODE_TOKEN 具有在目标命名空间建库的权限，并核对 GITCODE_REPO 的 owner 路径。');
process.exit(1);
