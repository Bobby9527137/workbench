#!/usr/bin/env node
/**
 * 生成发布构建使用的 update-sources.json。
 * 用法：node scripts/configure-update-feeds.mjs --github owner/repo --gitcode owner/repo
 * 也可通过环境变量 GITHUB_REPOSITORY / GITCODE_REPO 提供。未提供的源不会写入。
 */
import { writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { ROOT } from './lib/project.mjs';

function arg(name) {
  const index = process.argv.indexOf(name);
  return index >= 0 ? process.argv[index + 1] : undefined;
}

const github = arg('--github') ?? process.env.GITHUB_REPOSITORY ?? '';
const gitcode = arg('--gitcode') ?? process.env.GITCODE_REPO ?? '';
const apiBase = (arg('--gitcode-api-base') ?? (process.env.GITCODE_API_BASE?.trim() || 'https://api.gitcode.com/api/v5')).replace(/\/+$/, '');

const feeds = [];
if (github.trim()) {
  feeds.push({
    name: 'GitHub Releases',
    url: `https://api.github.com/repos/${github.trim()}/releases/latest`,
  });
}
if (gitcode.trim()) {
  feeds.push({
    name: 'GitCode Releases',
    url: `${apiBase}/repos/${gitcode.trim()}/releases/latest`,
  });
}

const target = join(ROOT, 'apps', 'desktop', 'src-tauri', 'update-sources.json');
writeFileSync(target, `${JSON.stringify({ feeds }, null, 2)}\n`, 'utf8');
console.log(`已写入 ${feeds.length} 个更新发布源：${target}`);
for (const feed of feeds) console.log(`  - ${feed.name}: ${feed.url}`);
