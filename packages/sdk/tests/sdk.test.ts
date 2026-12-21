import { describe, expect, it } from 'vitest';
import {
  ManifestError,
  formatSmartCopy,
  isKernelCompatible,
  normalizeFilename,
  parseManifest,
  tableToCsv,
  tableToHtml,
  tableToMarkdown,
  tableToTsv,
  tableToXlsxBase64,
  verifyPluginExports,
} from '../src';

const validManifest = {
  id: 'workbench.sample',
  name: '示例插件',
  version: '1.2.3',
  author: 'Workbench Core',
  description: '用于契约测试的示例插件',
  kernel: '>=0.1.0 <0.2.0',
  entry: 'index.tsx',
  permissions: [
    { id: 'storage', title: '本地数据', description: '读写自己的集合', required: true },
    { id: 'events', title: '事件总线', description: '发送与订阅事件' },
  ],
  contributes: {
    panels: [{ id: 'main', title: '示例面板', icon: 'flask-conical', order: 10 }],
    commands: [{ id: 'ping', title: '示例命令', keywords: ['ping'] }],
    data: [{ collection: 'probes', title: '探针', schema: { type: 'object' } }],
    exports: [{ id: 'report', title: '报告', format: 'md' }],
  },
};

describe('parseManifest', () => {
  it('规范化一份合法清单', () => {
    const manifest = parseManifest(validManifest);
    expect(manifest.id).toBe('workbench.sample');
    expect(manifest.permissions[0]?.required).toBe(true);
    expect(manifest.permissions[1]?.required).toBe(false);
    expect(manifest.contributes.panels?.[0]?.area).toBe('main');
    expect(manifest.contributes.commands?.[0]?.title).toBe('示例命令');
  });

  it('拒绝非法 id、版本范围与重复贡献 id', () => {
    expect(() =>
      parseManifest({
        ...validManifest,
        id: 'Bad ID!',
        version: 'next',
        kernel: 'not a range',
        entry: 'src/index.tsx',
        contributes: {
          panels: [
            { id: 'dup', title: 'A' },
            { id: 'dup', title: 'B' },
          ],
          exports: [{ id: 'x', title: 'X', format: 'exe' }],
        },
      }),
    ).toThrow(ManifestError);
    try {
      parseManifest({ ...validManifest, id: 'Bad ID!' });
    } catch (error) {
      const issues = (error as ManifestError).issues;
      expect(issues.some((issue) => issue.includes('id'))).toBe(true);
    }
  });

  it('未知贡献点会被拒绝', () => {
    expect(() => parseManifest({ ...validManifest, contributes: { widgets: [] } })).toThrow(/widgets/);
  });

  it('内核兼容范围判断', () => {
    const manifest = parseManifest(validManifest);
    expect(isKernelCompatible(manifest, '0.1.0')).toBe(true);
    expect(isKernelCompatible(manifest, '0.2.0')).toBe(false);
    expect(isKernelCompatible(manifest, '1.0.0')).toBe(false);
  });

  it('校验模块实现是否覆盖清单声明', () => {
    const manifest = parseManifest(validManifest);
    expect(verifyPluginExports(manifest, {})).toEqual([
      '缺少面板实现：panels.main',
      '缺少命令实现：commands.ping',
    ]);
    expect(
      verifyPluginExports(manifest, {
        panels: { main: () => null },
        commands: { ping: () => undefined },
      }),
    ).toEqual([]);
  });
});

describe('导出格式化', () => {
  const table = {
    columns: [
      { key: 'name', label: '名称' },
      { key: 'note', label: '备注' },
      { key: 'count', label: '数量' },
    ],
    rows: [
      { name: 'Alpha', note: '含,逗号 与 "引号"', count: 12 },
      { name: 'Beta | Pipe', note: '第一行\n第二行', count: null },
    ],
  };

  it('CSV 正确转义', () => {
    expect(tableToCsv(table)).toBe('名称,备注,数量\r\nAlpha,"含,逗号 与 ""引号""",12\r\nBeta | Pipe,"第一行\n第二行",\r\n');
  });

  it('TSV 清理换行与制表符', () => {
    const tsv = tableToTsv({ columns: [{ key: 'a', label: 'A' }], rows: [{ a: 'x\ty\nz' }] });
    expect(tsv).toBe('A\nx y z\n');
  });

  it('Markdown 表格转义竖线和换行', () => {
    expect(tableToMarkdown(table)).toContain('| Beta \\| Pipe | 第一行<br>第二行 |  |');
  });

  it('HTML 转义 < > &', () => {
    const html = tableToHtml({ columns: [{ key: 'a', label: '<b>' }], rows: [{ a: '<script>alert(1)</script>' }] });
    expect(html).toContain('&lt;b&gt;');
    expect(html).toContain('&lt;script&gt;alert(1)&lt;/script&gt;');
    expect(html).not.toContain('<script>alert(1)</script>');
  });

  it('XLSX 生成非空二进制（base64）', async () => {
    const base64 = await tableToXlsxBase64(table, '探针/记录');
    expect(base64.startsWith('UEsDB')).toBe(true);
    expect(base64.length).toBeGreaterThan(1000);
  });
});

describe('文件名与智能复制', () => {
  it('normalizeFilename 去掉路径与非法字符并补齐扩展名', () => {
    expect(normalizeFilename('../../etc/passwd', 'csv')).toBe('passwd.csv');
    expect(normalizeFilename('探针: 结果*2026', 'xlsx')).toBe('探针-结果-2026.xlsx');
    expect(normalizeFilename('探针: 结果/2026', 'xlsx')).toBe('2026.xlsx');
    expect(normalizeFilename('report.md', 'md')).toBe('report.md');
    expect(normalizeFilename('   ', 'json')).toBe('workbench-export.json');
  });

  it('formatSmartCopy 规范化文本', () => {
    const input = '  hello   \r\nworld\t\r\n\r\n\r\n\r\nend  \r\n';
    expect(formatSmartCopy(input, 'plain')).toBe('hello\nworld\n\nend');
    expect(formatSmartCopy(input, 'single-line')).toBe('hello world end');
    expect(formatSmartCopy(input, 'markdown')).toBe('hello\nworld\n\nend\n');
  });

  it('formatSmartCopy table 把 Markdown 表格转为 TSV', () => {
    const markdown = '| 名称 | 数量 |\n| --- | ---: |\n| Alpha | 12 |\n| Beta \\| B | 7 |';
    expect(formatSmartCopy(markdown, 'table')).toBe('名称\t数量\nAlpha\t12\nBeta | B\t7\n');
    expect(formatSmartCopy('没有表格', 'table')).toBe('没有表格');
  });
});
