#!/usr/bin/env node
/**
 * 架构边界检查：
 * 1. 插件只能从 @workbench/ui、@workbench/sdk、react 或插件包内相对路径导入；
 * 2. 插件不得写死颜色、内联样式或自带 CSS 文件（必须消费统一设计系统）；
 * 3. 设计系统包不得反向依赖 SDK 或应用壳层，非 tokens.css 的 UI 样式不得写死颜色；
 * 4. 每个插件包必须有 plugin.json + index.tsx，清单字段与贡献结构合法。
 */
import { existsSync, readdirSync, readFileSync, statSync } from 'node:fs';
import { extname, join, relative, resolve, sep } from 'node:path';

const ROOT = resolve(process.cwd());
const PLUGINS_DIR = join(ROOT, 'apps', 'desktop', 'plugins');
const UI_DIR = join(ROOT, 'packages', 'ui', 'src');

const ALLOWED_PLUGIN_IMPORTS = new Set(['react', 'react-dom', 'react/jsx-runtime', '@workbench/ui', '@workbench/sdk']);
const SOURCE_EXTENSIONS = new Set(['.ts', '.tsx', '.js', '.jsx', '.mjs']);
const STYLE_EXTENSIONS = new Set(['.css', '.scss', '.less', '.sass']);
const RAW_COLOR_RE = /#[0-9a-fA-F]{3,8}\b|\brgba?\(|\bhsla?\(/;
const INLINE_STYLE_RE = /\bstyle\s*=\s*\{\s*\{/;
const PLUGIN_ID_RE = /^[a-z][a-z0-9]*(?:[.-][a-z0-9]+)*$/;

const failures = [];
const notes = [];

function fail(file, message) {
  failures.push(`${relative(ROOT, file)}: ${message}`);
}

function walk(dir, result = []) {
  if (!existsSync(dir)) return result;
  for (const name of readdirSync(dir)) {
    if (name === 'node_modules' || name === 'dist') continue;
    const full = join(dir, name);
    const info = statSync(full);
    if (info.isDirectory()) walk(full, result);
    else result.push(full);
  }
  return result;
}

function stripComments(source) {
  return source.replace(/\/\*[\s\S]*?\*\//g, '').replace(/(^|[^:])\/\/[^\n]*/g, '$1');
}

function extractImports(source) {
  const imports = [];
  const patterns = [
    /(?:^|\n)\s*import\s+(?:type\s+)?(?:[\s\S]*?\s+from\s+)?['"]([^'"]+)['"]/g,
    /(?:^|\n)\s*export\s+(?:type\s+)?[\s\S]*?\s+from\s+['"]([^'"]+)['"]/g,
    /\bimport\s*\(\s*['"]([^'"]+)['"]\s*\)/g,
    /\brequire\s*\(\s*['"]([^'"]+)['"]\s*\)/g,
  ];
  for (const pattern of patterns) {
    let match;
    while ((match = pattern.exec(source)) !== null) imports.push(match[1]);
  }
  return [...new Set(imports)];
}

function checkPluginManifest(pluginDir, manifestPath) {
  let manifest;
  try {
    manifest = JSON.parse(readFileSync(manifestPath, 'utf8'));
  } catch (error) {
    fail(manifestPath, `JSON 解析失败：${error.message}`);
    return null;
  }
  const required = ['id', 'name', 'version', 'author', 'description', 'kernel', 'entry', 'permissions', 'contributes'];
  for (const key of required) {
    if (!(key in manifest)) fail(manifestPath, `缺少必需字段 ${key}`);
  }
  if (typeof manifest.id !== 'string' || !PLUGIN_ID_RE.test(manifest.id)) fail(manifestPath, 'id 必须是反向域名式小写标识');
  if (manifest.entry !== 'index.tsx') fail(manifestPath, 'entry 目前必须为 index.tsx');
  if (!Array.isArray(manifest.permissions)) fail(manifestPath, 'permissions 必须是数组');
  if (!manifest.contributes || typeof manifest.contributes !== 'object') fail(manifestPath, 'contributes 必须是对象');
  const allowedContributions = new Set(['panels', 'commands', 'data', 'exports']);
  for (const key of Object.keys(manifest.contributes ?? {})) {
    if (!allowedContributions.has(key)) fail(manifestPath, `不支持的贡献点 contributes.${key}`);
  }
  if (!existsSync(join(pluginDir, 'index.tsx'))) fail(join(pluginDir, 'index.tsx'), '缺少插件入口文件');
  return manifest;
}

function checkPlugins() {
  if (!existsSync(PLUGINS_DIR)) {
    notes.push('未发现 plugins 目录，跳过插件检查');
    return;
  }
  const seenIds = new Map();
  const pluginDirs = readdirSync(PLUGINS_DIR).filter((name) => statSync(join(PLUGINS_DIR, name)).isDirectory());
  if (pluginDirs.length === 0) notes.push('plugins 目录为空');

  for (const dirName of pluginDirs) {
    const pluginDir = join(PLUGINS_DIR, dirName);
    const manifestPath = join(pluginDir, 'plugin.json');
    if (!existsSync(manifestPath)) {
      fail(manifestPath, '插件目录缺少 plugin.json');
      continue;
    }
    const manifest = checkPluginManifest(pluginDir, manifestPath);
    if (manifest && typeof manifest.id === 'string') {
      if (seenIds.has(manifest.id)) fail(manifestPath, `插件 id 与 ${seenIds.get(manifest.id)} 重复`);
      else seenIds.set(manifest.id, relative(ROOT, pluginDir));
    }

    const files = walk(pluginDir);
    let importCount = 0;
    for (const file of files) {
      const ext = extname(file).toLowerCase();
      if (STYLE_EXTENSIONS.has(ext)) {
        fail(file, '插件不得自带样式文件；请使用 @workbench/ui 组件与设计 token');
        continue;
      }
      if (!SOURCE_EXTENSIONS.has(ext)) continue;
      const raw = readFileSync(file, 'utf8');
      const source = stripComments(raw);
      const imports = extractImports(raw);
      importCount += imports.length;
      for (const specifier of imports) {
        if (specifier.startsWith('.')) {
          const resolved = resolve(pluginDir, specifier);
          if (resolved !== pluginDir && !resolved.startsWith(pluginDir + sep)) {
            fail(file, `相对导入越出插件目录：${specifier}`);
          }
        } else if (!ALLOWED_PLUGIN_IMPORTS.has(specifier)) {
          fail(file, `不允许的导入来源：${specifier}（仅允许 react / @workbench/ui / @workbench/sdk / 包内相对导入）`);
        }
      }
      if (RAW_COLOR_RE.test(source)) {
        fail(file, '检测到写死的颜色值（hex / rgb / hsl）；请使用统一设计 token 或语义化组件');
      }
      if (INLINE_STYLE_RE.test(source)) {
        fail(file, '检测到内联样式对象；请使用 @workbench/ui 组件与布局类');
      }
    }
    notes.push(`插件 ${manifest?.id ?? dirName}（${dirName}）：${files.length} 个文件，${importCount} 条导入，合规`);
  }
}

function checkUiLayering() {
  const files = walk(UI_DIR);
  let checked = 0;
  for (const file of files) {
    const ext = extname(file).toLowerCase();
    const raw = readFileSync(file, 'utf8');
    const base = relative(UI_DIR, file);
    if (SOURCE_EXTENSIONS.has(ext)) {
      checked += 1;
      for (const specifier of extractImports(raw)) {
        if (specifier.includes('@workbench/sdk') || specifier.includes('apps/desktop') || specifier.includes('@/')) {
          fail(file, `设计系统不得依赖应用层或 SDK：${specifier}`);
        }
      }
    }
    if (STYLE_EXTENSIONS.has(ext) && !base.endsWith('tokens.css')) {
      checked += 1;
      if (RAW_COLOR_RE.test(stripComments(raw))) {
        fail(file, '非 tokens.css 的样式文件出现写死颜色；请改为 var(--wb-*) 设计 token');
      }
    }
  }
  notes.push(`设计系统分层：检查 ${checked} 个源文件 / 样式文件，未发现反向依赖或 token 外硬编码颜色`);
}

checkPlugins();
checkUiLayering();

if (failures.length > 0) {
  console.error(`\n✗ 架构边界检查失败（${failures.length} 项）：`);
  for (const failure of failures) console.error(`  - ${failure}`);
  process.exit(1);
}

console.log('✓ Workbench 架构边界检查通过');
for (const note of notes) console.log(`  · ${note}`);
