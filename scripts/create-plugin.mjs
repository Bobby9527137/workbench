#!/usr/bin/env node
/**
 * Workbench 插件脚手架。
 * 用法：npm run plugin:new -- <slug> [--name "显示名"] [--author "作者"] [--id "workbench.slug"]
 */
import { existsSync, mkdirSync, readdirSync, readFileSync, writeFileSync } from 'node:fs';
import { join, resolve } from 'node:path';

const ROOT = resolve(process.cwd());
const PLUGINS_DIR = join(ROOT, 'apps', 'desktop', 'plugins');
const SLUG_RE = /^[a-z][a-z0-9]*(?:-[a-z0-9]+)*$/;
const ID_RE = /^[a-z][a-z0-9]*(?:[.-][a-z0-9]+)*$/;

function usage() {
  console.log(`Workbench 插件脚手架

用法：
  npm run plugin:new -- <slug> [选项]

参数：
  slug                 插件目录名，kebab-case，例如 reading-list
  --name <名称>        显示名称，默认由 slug 生成
  --author <作者>      作者，默认 "Your Name"
  --id <插件 id>       默认 "workbench.<slug>"（反向域名式小写标识）
  -h, --help           显示本帮助

示例：
  npm run plugin:new -- reading-list --name "阅读清单"
  生成 apps/desktop/plugins/reading-list/{plugin.json,index.tsx}

生成后：
  1. 开发服务器会自动发现新的 plugin.json；
  2. 在「插件中心」启用并确认权限；
  3. 从侧栏「工具插件」或命令面板打开新面板。`);
}

function parseArgs(argv) {
  const options = { slug: null, name: null, author: null, id: null };
  for (let index = 0; index < argv.length; index += 1) {
    const arg = argv[index];
    if (arg === '-h' || arg === '--help') {
      options.help = true;
    } else if (arg === '--name' || arg === '--author' || arg === '--id') {
      const value = argv[index + 1];
      if (!value || value.startsWith('--')) {
        console.error(`错误：${arg} 需要一个值。`);
        process.exit(1);
      }
      options[arg.slice(2)] = value;
      index += 1;
    } else if (arg.startsWith('--')) {
      console.error(`错误：未知选项 ${arg}`);
      usage();
      process.exit(1);
    } else if (!options.slug) {
      options.slug = arg;
    } else {
      console.error(`错误：多余的位置参数 ${arg}`);
      process.exit(1);
    }
  }
  return options;
}

function titleCase(slug) {
  return slug
    .split('-')
    .filter(Boolean)
    .map((word) => word.charAt(0).toUpperCase() + word.slice(1))
    .join(' ');
}

function collectExistingIds() {
  const ids = new Set();
  if (!existsSync(PLUGINS_DIR)) return ids;
  for (const entry of readdirSync(PLUGINS_DIR, { withFileTypes: true })) {
    if (!entry.isDirectory()) continue;
    const manifestPath = join(PLUGINS_DIR, entry.name, 'plugin.json');
    if (!existsSync(manifestPath)) continue;
    try {
      const manifest = JSON.parse(readFileSync(manifestPath, 'utf8'));
      if (typeof manifest.id === 'string') ids.add(manifest.id);
    } catch {
      // 其他插件的损坏清单由插件中心与边界检查报告；这里只收集已解析的 id。
    }
  }
  return ids;
}

function manifestTemplate({ id, name, author, slug }) {
  const manifest = {
    id,
    name,
    version: '0.1.0',
    author,
    description: `待补充：用一两句话说明「${name}」解决什么问题，以及它不负责什么。`,
    icon: 'puzzle',
    kernel: '>=0.1.0 <0.2.0',
    entry: 'index.tsx',
    permissions: [
      {
        id: 'storage',
        title: '专属数据集合',
        description: `在 plugin:${id} 命名空间下读写 items 集合`,
        required: true,
      },
      {
        id: 'export',
        title: '导出文件',
        description: '把条目列表导出为 Markdown 报告并写入本机导出目录',
      },
      {
        id: 'clipboard',
        title: '系统剪贴板',
        description: '把摘要智能复制到系统剪贴板',
      },
    ],
    contributes: {
      panels: [
        {
          id: 'main',
          title: name,
          description: `「${name}」的主面板`,
          icon: 'puzzle',
          area: 'main',
          order: 100,
        },
      ],
      commands: [
        {
          id: 'open',
          title: `打开${name}`,
          description: '跳转到插件主面板',
          icon: 'puzzle',
          keywords: [slug, '打开', '面板'],
        },
        {
          id: 'quick-add',
          title: `快速新增一条${name}记录`,
          description: '不打开面板，直接向 items 集合写入一条示例记录',
          icon: 'plus',
          keywords: [slug, '新增', '添加'],
        },
      ],
      data: [
        {
          collection: 'items',
          title: `${name}条目`,
          description: '该插件专属的条目集合，其他插件无法读写',
          schema: {
            type: 'object',
            required: ['title', 'createdBy'],
            properties: {
              title: { type: 'string', description: '条目标题' },
              note: { type: 'string', description: '补充说明' },
              createdBy: { type: 'string', description: 'panel / command' },
              sequence: { type: 'integer', description: '写入时的毫秒时间戳' },
            },
          },
        },
      ],
      exports: [
        {
          id: 'report',
          title: `${name}导出报告`,
          format: 'md',
          description: 'Markdown 格式的条目报告',
        },
      ],
    },
  };
  return `${JSON.stringify(manifest, null, 2)}\n`;
}

function indexTemplate({ id, name }) {
  // 注意：模板内不能出现未经转义的模板字符串反引号以外的注入点；name/id 在这里是不可信输入。
  // 因此展示名称一律从 ctx.manifest.name 读取，源码中只包含经过校验的 id 注释。
  void name;
  return `import { useCallback, useEffect, useState } from 'react';
import {
  buildMarkdownDocument,
  definePlugin,
  formatBytes,
  type DataRecord,
  type ExportTable,
  type JsonValue,
  type PanelProps,
} from '@workbench/sdk';
import {
  Badge,
  Button,
  Callout,
  Card,
  EmptyState,
  Icon,
  PageHeader,
  SectionHeading,
} from '@workbench/ui';

// 插件 id：${id}
// 这个脚手架只使用 @workbench/ui 与设计 token；不要在这里写死颜色或自造基础组件。

function fieldsOf(record: DataRecord): Record<string, JsonValue> {
  return record.data && typeof record.data === 'object' && !Array.isArray(record.data)
    ? (record.data as Record<string, JsonValue>)
    : {};
}

function errorText(error: unknown): string {
  return error instanceof Error ? error.message : String(error);
}

function MainPanel({ ctx }: PanelProps) {
  const [items, setItems] = useState<DataRecord[]>([]);
  const [busy, setBusy] = useState<string | null>(null);

  const load = useCallback(async () => {
    try {
      const rows = await ctx.storage.list('items', { limit: 30 });
      setItems(rows);
    } catch (error) {
      ctx.notifications.toast({ title: '读取条目失败', description: errorText(error), tone: 'danger' });
    }
  }, [ctx]);

  useEffect(() => {
    void load();
  }, [load]);

  const run = async (key: string, action: () => Promise<void>, errorTitle: string) => {
    setBusy(key);
    try {
      await action();
    } catch (error) {
      ctx.notifications.toast({ title: errorTitle, description: errorText(error), tone: 'danger' });
    } finally {
      setBusy(null);
    }
  };

  const addItem = () =>
    run(
      'add',
      async () => {
        await ctx.storage.put('items', null, {
          title: \`新条目 \${new Date().toLocaleTimeString('zh-CN', { hour12: false })}\`,
          note: '来自插件面板',
          createdBy: 'panel',
          sequence: Date.now(),
        });
        await load();
        ctx.notifications.toast({ title: '已新增条目', description: '记录已写入专属集合 items。', tone: 'success' });
      },
      '新增条目失败',
    );

  const exportReport = () =>
    run(
      'export',
      async () => {
        const table: ExportTable = {
          columns: [
            { key: 'id', label: '记录 ID' },
            { key: 'title', label: '标题' },
            { key: 'note', label: '说明' },
            { key: 'createdAt', label: '创建时间' },
          ],
          rows: items.map((record) => ({
            id: record.id,
            title: typeof fieldsOf(record).title === 'string' ? fieldsOf(record).title : '',
            note: typeof fieldsOf(record).note === 'string' ? fieldsOf(record).note : '',
            createdAt: record.createdAt,
          })),
        };
        const content = buildMarkdownDocument({
          title: ctx.manifest.name + ' · 条目报告',
          summary: \`生成时间：\${new Date().toISOString()} · 共 \${items.length} 条\`,
          table,
          footer: '由 ' + ctx.pluginId + ' 通过 Workbench 统一导出层生成。',
        });
        const file = await ctx.export.save({ filename: ctx.manifest.id + '-report', format: 'md', content });
        ctx.notifications.toast({ title: '报告已导出', description: file.filename + ' · ' + formatBytes(file.bytes), tone: 'success' });
      },
      '导出失败',
    );

  const copySummary = () =>
    run(
      'copy',
      async () => {
        const summary = \`# \${ctx.manifest.name}摘要\\n\\n- 条目数量：\${items.length}\\n- 最近一条：\${items[0] ? items[0].id : '暂无'}\\n\`;
        await ctx.export.copy(summary, { mode: 'markdown' });
        ctx.notifications.toast({ title: '已智能复制摘要', description: '换行与空行已按 Markdown 规范化。', tone: 'success' });
      },
      '复制失败',
    );

  return (
    <div className="wb-page wb-stack">
      <PageHeader
        eyebrow={\`EXTENSION / \${ctx.pluginId.toUpperCase()}\`}
        title={ctx.manifest.name}
        meta={<Badge tone="success" dot>运行中</Badge>}
        description={ctx.manifest.description}
        actions={
          <Button variant="primary" leadingIcon={<Icon name="plus" size={15} />} loading={busy === 'add'} onClick={() => void addItem()}>
            新增条目
          </Button>
        }
      />

      <Callout tone="info" title="这是脚手架生成的起点">
        修改本文件实现真正的工具逻辑；清单 plugin.json 控制插件能贡献什么、需要哪些权限。数据只能写入清单声明的 items 集合。
      </Callout>

      <Card>
        <SectionHeading
          title="条目集合"
          description={\`当前显示最近 \${items.length} 条 · 命名空间 plugin:\${ctx.pluginId}/items\`}
          actions={
            <Button variant="ghost" size="sm" leadingIcon={<Icon name="refresh" size={14} />} onClick={() => void load()}>
              刷新
            </Button>
          }
        />
        {items.length === 0 ? (
          <EmptyState
            compact
            icon={<Icon name="inbox" size={18} />}
            title="还没有条目"
            description="点击右上角「新增条目」，或从命令面板执行快速新增命令。"
          />
        ) : (
          <div className="wb-list">
            {items.map((record) => {
              const fields = fieldsOf(record);
              return (
                <div key={record.id} className="wb-list-item">
                  <div className="wb-list-item__main">
                    <span className="wb-list-item__title">
                      {typeof fields.title === 'string' ? fields.title : record.id}
                    </span>
                    <span className="wb-list-item__meta">
                      {typeof fields.note === 'string' ? fields.note : '—'} · v{record.revision}
                    </span>
                  </div>
                  <Icon name="circle-dot" size={14} />
                </div>
              );
            })}
          </div>
        )}
      </Card>

      <div className="wb-grid-2">
        <Card>
          <SectionHeading title="导出与智能复制" description="演示统一导出层与系统剪贴板" />
          <div className="wb-row">
            <Button
              variant="secondary"
              leadingIcon={<Icon name="file-down" size={14} />}
              loading={busy === 'export'}
              disabled={!ctx.hasPermission('export')}
              onClick={() => void exportReport()}
            >
              导出 Markdown 报告
            </Button>
            <Button
              variant="ghost"
              leadingIcon={<Icon name="copy" size={14} />}
              loading={busy === 'copy'}
              disabled={!ctx.hasPermission('clipboard')}
              onClick={() => void copySummary()}
            >
              智能复制摘要
            </Button>
          </div>
        </Card>

        <Card>
          <SectionHeading title="权限与契约" description="未获授权的操作会被运行时拒绝" />
          <div className="wb-list">
            {ctx.manifest.permissions.map((permission) => (
              <div key={permission.id} className="wb-list-item">
                <div className="wb-list-item__main">
                  <span className="wb-list-item__title">{permission.title}</span>
                  <span className="wb-list-item__meta">{permission.description}</span>
                </div>
                <Badge tone={ctx.hasPermission(permission.id) ? 'success' : 'warning'}>
                  {ctx.hasPermission(permission.id) ? '已授权' : '未授权'}
                </Badge>
              </div>
            ))}
          </div>
        </Card>
      </div>
    </div>
  );
}

export default definePlugin({
  panels: {
    main: MainPanel,
  },
  commands: {
    open: (ctx) => {
      ctx.navigation.openPanel('main');
    },
    'quick-add': async (ctx) => {
      try {
        await ctx.storage.put('items', null, {
          title: '来自命令面板的条目',
          note: 'quick-add command',
          createdBy: 'command',
          sequence: Date.now(),
        });
        ctx.notifications.toast({ title: '已写入一条记录', description: ctx.manifest.name, tone: 'success' });
        ctx.navigation.openPanel('main');
      } catch (error) {
        ctx.notifications.toast({ title: '快速新增失败', description: errorText(error), tone: 'danger' });
      }
    },
  },
});
`;
}

const options = parseArgs(process.argv.slice(2));
if (options.help) {
  usage();
  process.exit(0);
}
if (!options.slug) {
  console.error('错误：缺少插件目录名 <slug>。');
  usage();
  process.exit(1);
}
if (!SLUG_RE.test(options.slug)) {
  console.error('错误：slug 必须是小写 kebab-case，例如 reading-list。');
  process.exit(1);
}

const name = (options.name ?? titleCase(options.slug)).trim();
if (!name || name.length > 40) {
  console.error('错误：显示名称不能为空且不超过 40 个字符。');
  process.exit(1);
}
const author = (options.author ?? 'Your Name').trim();
if (!author || author.length > 60) {
  console.error('错误：作者名称不能为空且不超过 60 个字符。');
  process.exit(1);
}
const id = options.id ?? `workbench.${options.slug}`;
if (!ID_RE.test(id) || id.length > 64) {
  console.error('错误：插件 id 必须是小写反向域名式标识，例如 workbench.reading-list。');
  process.exit(1);
}
if (collectExistingIds().has(id)) {
  console.error(`错误：插件 id「${id}」已被其他插件占用。`);
  process.exit(1);
}

const targetDir = join(PLUGINS_DIR, options.slug);
if (existsSync(targetDir)) {
  console.error(`错误：目录已存在，脚手架不会覆盖：${targetDir}`);
  process.exit(1);
}

mkdirSync(targetDir, { recursive: true });
writeFileSync(join(targetDir, 'plugin.json'), manifestTemplate({ id, name, author, slug: options.slug }), 'utf8');
writeFileSync(join(targetDir, 'index.tsx'), indexTemplate({ id, name }), 'utf8');

console.log(`已创建插件「${name}」`);
console.log(`  清单：apps/desktop/plugins/${options.slug}/plugin.json`);
console.log(`  入口：apps/desktop/plugins/${options.slug}/index.tsx`);
console.log(`  id  ：${id}`);
console.log('');
console.log('下一步：');
console.log('  1. 保持 npm run dev 运行（或重新启动），Vite 会自动发现新插件包；');
console.log('  2. 打开「插件中心」，点击「启用」并确认权限；');
console.log('  3. 从侧栏「工具插件」或命令面板打开新面板；');
console.log('  4. 修改 index.tsx 与 plugin.json 实现你的工具，运行 npm run verify 自检。');
