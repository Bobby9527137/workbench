import semver from 'semver';
import type {
  CommandDeclaration,
  DataCollectionDeclaration,
  ExportDeclaration,
  JsonObject,
  PanelDeclaration,
  PluginManifest,
  PluginPermissionDeclaration,
} from './contracts';

export const KERNEL_VERSION = '0.2.0';
export const SDK_VERSION = '0.2.0';
export const PLUGIN_ENTRY = 'index.tsx';

export class ManifestError extends Error {
  readonly issues: string[];

  constructor(issues: string[]) {
    super(`插件清单校验失败：${issues.join('；')}`);
    this.name = 'ManifestError';
    this.issues = issues;
  }
}

const PLUGIN_ID_RE = /^[a-z][a-z0-9]*(?:[.-][a-z0-9]+)*$/;
const CONTRIBUTION_ID_RE = /^[a-z][a-z0-9]*(?:-[a-z0-9]+)*$/;
const COLLECTION_RE = /^[a-z][a-z0-9_-]*$/;
const PERMISSION_RE = /^[a-z][a-z0-9]*(?:[.-][a-z0-9]+)*$/;

const EXPORT_FORMATS = new Set(['md', 'csv', 'tsv', 'json', 'xlsx', 'xls', 'pdf', 'doc', 'docx', 'zip', 'txt', 'html']);

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

function isNonEmptyString(value: unknown, max = 500): value is string {
  return typeof value === 'string' && value.trim().length > 0 && value.length <= max;
}

function validatePermissions(raw: unknown, issues: string[]): PluginPermissionDeclaration[] {
  if (!Array.isArray(raw)) {
    issues.push('permissions 必须是数组');
    return [];
  }
  const seen = new Set<string>();
  const result: PluginPermissionDeclaration[] = [];
  for (const [index, item] of raw.entries()) {
    if (!isRecord(item)) {
      issues.push(`permissions[${index}] 必须是对象`);
      continue;
    }
    const id = item.id;
    if (!isNonEmptyString(id, 64) || !PERMISSION_RE.test(id)) {
      issues.push(`permissions[${index}].id 非法`);
      continue;
    }
    if (seen.has(id)) {
      issues.push(`permissions 中 id 重复：${id}`);
      continue;
    }
    seen.add(id);
    if (!isNonEmptyString(item.title, 80)) issues.push(`permissions[${id}].title 缺失`);
    if (!isNonEmptyString(item.description, 300)) issues.push(`permissions[${id}].description 缺失`);
    if (item.required !== undefined && typeof item.required !== 'boolean') {
      issues.push(`permissions[${id}].required 必须是布尔值`);
    }
    result.push({
      id,
      title: typeof item.title === 'string' ? item.title.trim() : id,
      description: typeof item.description === 'string' ? item.description.trim() : '',
      required: item.required === true,
    });
  }
  return result;
}

function uniqueId(
  value: unknown,
  label: string,
  regex: RegExp,
  seen: Set<string>,
  issues: string[],
): string | null {
  if (typeof value !== 'string' || !regex.test(value) || value.length > 64) {
    issues.push(`${label} 非法`);
    return null;
  }
  if (seen.has(value)) {
    issues.push(`${label} 重复：${value}`);
    return null;
  }
  seen.add(value);
  return value;
}

function validatePanels(raw: unknown, issues: string[]): PanelDeclaration[] {
  if (raw === undefined) return [];
  if (!Array.isArray(raw)) {
    issues.push('contributes.panels 必须是数组');
    return [];
  }
  const seen = new Set<string>();
  const panels: PanelDeclaration[] = [];
  raw.forEach((item, index) => {
    if (!isRecord(item)) {
      issues.push(`contributes.panels[${index}] 必须是对象`);
      return;
    }
    const id = uniqueId(item.id, `contributes.panels[${index}].id`, CONTRIBUTION_ID_RE, seen, issues);
    if (!id) return;
    if (!isNonEmptyString(item.title, 80)) issues.push(`panels[${id}].title 缺失`);
    if (item.area !== undefined && item.area !== 'main') {
      issues.push(`panels[${id}].area 仅支持 main`);
    }
    if (item.order !== undefined && (typeof item.order !== 'number' || !Number.isFinite(item.order))) {
      issues.push(`panels[${id}].order 必须是数字`);
    }
    panels.push({
      id,
      title: typeof item.title === 'string' ? item.title.trim() : id,
      description: typeof item.description === 'string' ? item.description : undefined,
      icon: typeof item.icon === 'string' ? item.icon : undefined,
      area: 'main',
      order: typeof item.order === 'number' ? item.order : undefined,
    });
  });
  return panels.sort((a, b) => (a.order ?? 100) - (b.order ?? 100));
}

function validateCommands(raw: unknown, issues: string[]): CommandDeclaration[] {
  if (raw === undefined) return [];
  if (!Array.isArray(raw)) {
    issues.push('contributes.commands 必须是数组');
    return [];
  }
  const seen = new Set<string>();
  const commands: CommandDeclaration[] = [];
  raw.forEach((item, index) => {
    if (!isRecord(item)) {
      issues.push(`contributes.commands[${index}] 必须是对象`);
      return;
    }
    const id = uniqueId(item.id, `contributes.commands[${index}].id`, CONTRIBUTION_ID_RE, seen, issues);
    if (!id) return;
    if (!isNonEmptyString(item.title, 100)) issues.push(`commands[${id}].title 缺失`);
    if (item.keywords !== undefined && (!Array.isArray(item.keywords) || item.keywords.some((k) => typeof k !== 'string'))) {
      issues.push(`commands[${id}].keywords 必须是字符串数组`);
    }
    commands.push({
      id,
      title: typeof item.title === 'string' ? item.title.trim() : id,
      description: typeof item.description === 'string' ? item.description : undefined,
      keywords: Array.isArray(item.keywords) ? item.keywords.filter((k): k is string => typeof k === 'string') : undefined,
      icon: typeof item.icon === 'string' ? item.icon : undefined,
    });
  });
  return commands;
}

function validateData(raw: unknown, issues: string[]): DataCollectionDeclaration[] {
  if (raw === undefined) return [];
  if (!Array.isArray(raw)) {
    issues.push('contributes.data 必须是数组');
    return [];
  }
  const seen = new Set<string>();
  const data: DataCollectionDeclaration[] = [];
  raw.forEach((item, index) => {
    if (!isRecord(item)) {
      issues.push(`contributes.data[${index}] 必须是对象`);
      return;
    }
    const collection = uniqueId(item.collection, `contributes.data[${index}].collection`, COLLECTION_RE, seen, issues);
    if (!collection) return;
    if (!isNonEmptyString(item.title, 80)) issues.push(`data[${collection}].title 缺失`);
    if (item.schema !== undefined && !isRecord(item.schema)) {
      issues.push(`data[${collection}].schema 必须是对象`);
    }
    data.push({
      collection,
      title: typeof item.title === 'string' ? item.title.trim() : collection,
      description: typeof item.description === 'string' ? item.description : undefined,
      schema: isRecord(item.schema) ? (item.schema as JsonObject) : undefined,
    });
  });
  return data;
}

function validateExports(raw: unknown, issues: string[]): ExportDeclaration[] {
  if (raw === undefined) return [];
  if (!Array.isArray(raw)) {
    issues.push('contributes.exports 必须是数组');
    return [];
  }
  const seen = new Set<string>();
  const exports: ExportDeclaration[] = [];
  raw.forEach((item, index) => {
    if (!isRecord(item)) {
      issues.push(`contributes.exports[${index}] 必须是对象`);
      return;
    }
    const id = uniqueId(item.id, `contributes.exports[${index}].id`, CONTRIBUTION_ID_RE, seen, issues);
    if (!id) return;
    if (!isNonEmptyString(item.title, 80)) issues.push(`exports[${id}].title 缺失`);
    if (typeof item.format !== 'string' || !EXPORT_FORMATS.has(item.format)) {
      issues.push(`exports[${id}].format 不受支持`);
    }
    exports.push({
      id,
      title: typeof item.title === 'string' ? item.title.trim() : id,
      format: (typeof item.format === 'string' ? item.format : 'txt') as ExportDeclaration['format'],
      description: typeof item.description === 'string' ? item.description : undefined,
    });
  });
  return exports;
}

/** 校验并规范化一份插件清单；失败时抛出带完整问题列表的 ManifestError。 */
export function parseManifest(raw: unknown): PluginManifest {
  if (!isRecord(raw)) throw new ManifestError(['清单必须是 JSON 对象']);
  const issues: string[] = [];

  if (typeof raw.id !== 'string' || !PLUGIN_ID_RE.test(raw.id) || raw.id.length > 64) {
    issues.push('id 必须是反向域名式小写标识（如 workbench.lab）');
  }
  if (!isNonEmptyString(raw.name, 60)) issues.push('name 缺失或过长');
  if (typeof raw.version !== 'string' || semver.valid(raw.version) === null) {
    issues.push('version 必须是合法 semver');
  }
  if (!isNonEmptyString(raw.author, 80)) issues.push('author 缺失或过长');
  if (!isNonEmptyString(raw.description, 400)) issues.push('description 缺失或过长');
  if (raw.icon !== undefined && !isNonEmptyString(raw.icon, 48)) issues.push('icon 非法');
  if (typeof raw.kernel !== 'string' || semver.validRange(raw.kernel) === null) {
    issues.push('kernel 必须是合法 semver 范围');
  }
  if (raw.entry !== PLUGIN_ENTRY) issues.push(`entry 目前固定为 ${PLUGIN_ENTRY}`);
  if (raw.homepage !== undefined && typeof raw.homepage !== 'string') issues.push('homepage 必须是字符串');
  if (!isRecord(raw.contributes)) issues.push('contributes 必须是对象');

  const permissions = validatePermissions(raw.permissions, issues);
  const contributesRaw = isRecord(raw.contributes) ? raw.contributes : {};
  const panels = validatePanels(contributesRaw.panels, issues);
  const commands = validateCommands(contributesRaw.commands, issues);
  const data = validateData(contributesRaw.data, issues);
  const exports = validateExports(contributesRaw.exports, issues);

  if (isRecord(raw.contributes)) {
    for (const key of Object.keys(raw.contributes)) {
      if (!['panels', 'commands', 'data', 'exports'].includes(key)) {
        issues.push(`contributes.${key} 不是受支持的贡献点`);
      }
    }
  }

  if (issues.length > 0) throw new ManifestError(issues);

  return {
    id: raw.id as string,
    name: (raw.name as string).trim(),
    version: raw.version as string,
    author: (raw.author as string).trim(),
    description: (raw.description as string).trim(),
    icon: raw.icon as string | undefined,
    kernel: raw.kernel as string,
    entry: PLUGIN_ENTRY,
    permissions,
    contributes: {
      panels,
      commands,
      data,
      exports,
    },
    homepage: raw.homepage as string | undefined,
  };
}

/** 检查插件声明的内核范围是否兼容当前内核。 */
export function isKernelCompatible(manifest: PluginManifest, kernelVersion = KERNEL_VERSION): boolean {
  try {
    return semver.satisfies(kernelVersion, manifest.kernel, { includePrerelease: false });
  } catch {
    return false;
  }
}

/** 校验插件模块是否提供了清单声明的全部面板与命令入口。 */
export function verifyPluginExports(
  manifest: PluginManifest,
  moduleExports: { panels?: Record<string, unknown>; commands?: Record<string, unknown> },
): string[] {
  const issues: string[] = [];
  for (const panel of manifest.contributes.panels ?? []) {
    if (typeof moduleExports.panels?.[panel.id] !== 'function') {
      issues.push(`缺少面板实现：panels.${panel.id}`);
    }
  }
  for (const command of manifest.contributes.commands ?? []) {
    if (typeof moduleExports.commands?.[command.id] !== 'function') {
      issues.push(`缺少命令实现：commands.${command.id}`);
    }
  }
  return issues;
}
