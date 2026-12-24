# 插件契约与开发指南

> 契约版本：v0.2 · 内核兼容范围示例：`>=0.2.0 <0.3.0`

插件是 Workbench 接入工具的唯一方式。一个插件包由 **清单（plugin.json）** 与 **入口模块（index.tsx）** 组成，放在 `apps/desktop/plugins/<slug>/`。壳层不包含任何业务工具；插件只能通过清单声明与 `PluginContext` 使用底座能力。

## 1. 创建脚手架

```bash
npm run plugin:new -- my-tool --name "我的工具" --author "Your Name"
# 可选：--id workbench.my-tool（默认 workbench.<slug>）
```

生成内容：

```text
apps/desktop/plugins/my-tool/
├─ plugin.json     # 清单：权限、面板、命令、数据集合、导出
└─ index.tsx       # 默认导出 definePlugin({ panels, commands, activate?, deactivate? })
```

开发服务器保持运行时，新清单与入口会被 Vite 自动发现。打开「插件中心」→「启用」→ 在权限对话框确认授权，即可从侧栏「工具插件」或命令面板打开。脚手架不会覆盖已存在目录，`npm run check:boundaries` 与 `npm run verify` 可在提交前验证契约。

## 2. 清单字段

```jsonc
{
  "id": "workbench.lab",                  // 必填，反向域名式小写标识；全局唯一
  "name": "底座实验室",                   // 必填，显示名称
  "version": "0.1.0",                     // 必填，合法 semver
  "author": "Workbench Core",             // 必填
  "description": "……",                    // 必填，不超过 400 字符
  "icon": "flask-conical",                // 可选，必须是 @workbench/ui 图标注册表中的名称
  "kernel": ">=0.2.0 <0.3.0",             // 必填，semver 范围；不兼容时禁止启用
  "entry": "index.tsx",                   // v0.1 固定为 index.tsx
  "permissions": [
    {
      "id": "storage",                    // 权限标识
      "title": "专属数据集合",            // 权限对话框显示名
      "description": "……",               // 为什么需要
      "required": true                    // 可选；true 时启用时锁定勾选
    }
  ],
  "contributes": {
    "panels": [
      {
        "id": "console",                  // 插件内唯一，kebab-case
        "title": "底座实验室",
        "description": "……",
        "icon": "flask-conical",
        "area": "main",                  // v0.1 仅支持 main
        "order": 100
      }
    ],
    "commands": [
      {
        "id": "self-check",               // 插件内唯一，kebab-case
        "title": "运行底座自检",
        "description": "……",
        "icon": "sparkles",
        "keywords": ["自检", "诊断"]
      }
    ],
    "data": [
      {
        "collection": "probes",           // 集合白名单，小写字母/数字/_/-
        "title": "自检探针",
        "description": "……",
        "schema": {                       // 字段约定（JSON Schema 子集，用于文档与数据页展示）
          "type": "object",
          "required": ["note", "createdBy"],
          "properties": {
            "note": { "type": "string" },
            "createdBy": { "type": "string" },
            "sequence": { "type": "integer" }
          }
        }
      }
    ],
    "exports": [
      {
        "id": "report",                   // 导出声明
        "title": "底座自检报告",
        "format": "md",                   // md / csv / tsv / json / xlsx / txt / html
        "description": "……"
      }
    ]
  }
}
```

### 校验规则（`parseManifest`）

- 顶层未知贡献点（不在 panels / commands / data / exports 中）会被拒绝。
- 重复的面板 / 命令 / 数据集合 / 导出 ID 会被拒绝。
- 权限 ID 不能重复；每个权限必须有 `title` 与 `description`。
- `entry` 必须是 `index.tsx`；`kernel` 必须是合法 semver 范围。
- 内核版本兼容性由 `isKernelCompatible` 使用 `semver.satisfies` 判断。

## 3. 模块入口

```tsx
import { definePlugin, type PanelProps } from '@workbench/sdk';

function ConsolePanel({ ctx }: PanelProps) {
  // 只能通过 ctx 使用能力；组件从 @workbench/ui 引入
  return <div className="wb-page wb-stack">…</div>;
}

export default definePlugin({
  panels: {
    console: ConsolePanel,               // key 必须与清单 panels[].id 一致
  },
  commands: {
    'self-check': async (ctx) => {       // key 必须与清单 commands[].id 一致
      await ctx.storage.put('probes', null, { note: '来自命令面板', createdBy: 'palette-command' });
      ctx.events.emit('self-check', { at: new Date().toISOString() });
      ctx.navigation.openPanel('console');
      ctx.notifications.toast({ title: '自检已启动', tone: 'success' });
    },
  },
  activate(ctx) {
    // 可选：插件被激活时调用；可返回清理函数
    return () => { /* 可选的同步清理 */ };
  },
  deactivate(ctx) {
    // 可选：停用前调用
  },
});
```

### 激活前检查

运行时在调用 `activate` 前会验证清单声明的每个面板与命令在模块中都有对应实现；缺少实现时触发的错误会写入日志并使插件进入 `error` 状态，而不会被部分装载。

### 生命周期与清理

1. `enable(id, permissions)` → 权限规范化 → 持久化启用 → 动态加载模块 → 校验导出 → 构建上下文 → 注册贡献 → `activate(ctx)`。
2. `activate` 返回的函数、`ctx.events.on` 返回的取消订阅函数，会在停用时**逆序**执行，随后调用 `deactivate(ctx)`。
3. 面板组件卸载时会自动清理 React 副作用；但 `ctx.events.on` 的订阅仍应通过返回的取消函数或依赖 `activate` 清理。
4. 停用不会删除插件数据、权限记录或设置；重新启用后数据仍在。若当前视图是被停用插件的面板，壳层自动回到概览。

### 按需加载与进程模型

- 插件是否启用完全取决于用户选择：内置插件在插件中心默认停用；启用状态按插件持久化，停用后重启应用仍保持停用。
- **未启用或已停用**：不动态导入插件入口模块（不执行顶层代码）、不注册面板 / 命令、不监听事件、不保留示例或任务；停用还会调用 `taskManager.cancelForPlugin` 取消该插件排队、运行中与等待重试的任务并触发 `AbortSignal`，随后清理事件订阅、示例与上下文能力。
- 停用后旧上下文的异步调用会抛出 `plugin_inactive`，避免已停用插件通过遗留异步回调继续写数据或触发导出。
- **进程模型**：插件不创建独立系统进程或常驻后台服务。启用的插件在宿主 WebView 渲染进程中共享运行，Rust 内核（文件、任务账本、受控外网）运行在同一应用进程；停用插件不保留任何可执行后台工作。
- 插件运行时、状态机与清理路径不含平台分支，Windows 与 macOS 行为一致。

## 4. 权限

| 权限 ID | 解锁能力 | 典型声明 |
| --- | --- | --- |
| `storage` | `ctx.storage` 读写已声明的数据集合 | 必需 |
| `tasks` | `ctx.tasks.run/list/cancel` | 必需 |
| `export` | `ctx.export.save` 写入本机导出目录 | 必需或可选 |
| `clipboard` | `ctx.export.copy` 写入系统剪贴板 | 可选 |
| `events` | `ctx.events.emit/on` 插件事件总线 | 可选 |
| `network` | `ctx.network.*` 通过内核白名单发起外网请求并管理本机凭据（不回传明文） | 业务需要取数时声明 |

- 启用插件时弹出权限对话框：必需权限锁定勾选；可选权限默认勾选、可取消。首次启用后可在「插件中心 → 详情 → 权限配置」中调整并保存。
- 运行中的插件立即感知授权变化：新增权限立即可用，撤销的权限在下次调用时抛出 `permission_denied`。
- 插件清单如果声明了自定义权限 ID，运行时同样按 ID 检查，但内置能力只识别上表 ID。建议统一使用上表 ID 以便用户理解。

## 5. PluginContext API

```ts
interface PluginContext {
  readonly pluginId: string;
  readonly manifest: PluginManifest;
  readonly kernelVersion: string;
  hasPermission(permissionId: string): boolean;

  storage: {
    list(collection, options?: { limit?: number; offset?: number; search?: string }): Promise<DataRecord[]>;
    get(collection, id): Promise<DataRecord | null>;
    put(collection, id: string | null, data: JsonValue): Promise<DataRecord>;
    delete(collection, id): Promise<boolean>;
    clear(collection): Promise<number>;
  };

  tasks: {
    run(options: {
      title: string;
      maxAttempts?: number;               // 1–5，默认 3
      payload?: JsonValue;
      handler: (helpers: {
        attempt: number;                  // 从 1 开始
        maxAttempts: number;
        signal: AbortSignal;              // 取消时触发；处理器应响应
        report: (progress: number, message?: string) => Promise<void>;
      }) => Promise<JsonValue | void>;
    }): Promise<string>;                  // 返回任务 ID
    list(): Promise<Task[]>;              // 仅当前插件任务
    cancel(taskId: string): Promise<void>;
  };

  events: {
    emit(event: string, payload?: JsonValue): void;      // 实际频道：plugin:<id>:<event>
    on(event: string, handler: (payload: JsonValue | undefined) => void): () => void;
  };

  export: {
    save(request: { filename; format; content; encoding?: 'utf8' | 'base64' }): Promise<ExportResult>;
    copy(text: string, options?: { mode?: 'plain' | 'markdown' | 'single-line' | 'table' }): Promise<void>;
  };

  notifications: { toast(input: { title; description?; tone?; duration? }): void };
  logger: {
    debug/info/warn/error(event: string, message: string, detail?: JsonValue): void;
  };
  navigation: { openPanel(panelId: string): void };

  network: {
    // 只返回字段是否配置，不下发明文；值保存在 ~/.workbench/secrets/（可用 WORKBENCH_SECRET_DIR 覆盖）
    secretStatus(): Promise<Array<{ provider: 'fuyao' | 'ifind' | 'qeubee'; configured: boolean; fields: Record<string, boolean> }>>;
    setSecret(provider, field: string, value: string): Promise<NetworkSecretStatus[]>;
    clearSecret(provider, field?: string): Promise<NetworkSecretStatus[]>;
    // Fuyao：只能传 path（精确命中 Rust 端 allowlist）；iFinD：只能传 endpoint（函数名）与 JSON payload；qeubee：endpoint 为 connect / list_tools / call_tool
    request(request: { provider; path?: string; endpoint?: string; payload?: JsonObject }): Promise<{ status; ok; body }>;
  };

  examples: {
    // 当前面板注册随机实例；宿主 PageHeader 会自动显示统一「随机实例」按钮
    register(owner: string, examples: Array<{ id: string; title: string; hint?: string; apply: () => void | Promise<void> }>): () => void;
  };
}
```

### 受控外网与随机实例

- `network` 由 Rust 端 `kernel/network.rs` 实现：Fuyao 域名固定为 `fuyao.aicubes.cn`，路径按端点白名单校验（不接收任意 URL、禁止重定向）；iFinD 函数按白名单映射到 `quantapi.51ifind.com` / `ft.10jqka.com.cn`。
- Fuyao 凭据使用 `X-api-key`；iFinD 支持 `refresh_token`（内核换取/刷新 `access_token`，只缓存在内存）或短期 `access_token`，请求头使用 `access_token`。两者都由内核注入，不回传前端、不写日志。
- 凭据默认目录 `~/.workbench/secrets/`：`fuyao.key`（兼容旧名 `tonghuashun.key`）、`ifind.refresh_token`、`ifind.access_token`、`qeubee.access_key`、`qeubee.access_token`。
- qeubee MCP 只允许固定端点 `https://data-api.qeubee.cn/sumscope/common/mcp/stream`：Access Key 注入 `X-Access-Key`，可选 OAuth Token 注入 `Authorization: Bearer`；内核维护 `Mcp-Session-Id` 与协议版本，处理 JSON / SSE 响应，会话失效时重建并重试一次。
- `chinabond`（中央结算公司 / 中国债券信息网）与 `shch`（上海清算所）为免密钥官方公开数据通道：`network.request({ provider: 'chinabond' | 'shch', endpoint, payload })`，由 Rust 内核按固定官方域名、固定动作白名单与参数校验访问；不接受任意 URL。`chinabond` 动作为 `monthly_range / monthly_list / monthly_file / research_index / research_detail / settlement_index / settlement_detail / index_duration / attachment`；`shch` 动作为 `daily_max / daily_report / monthly_list / attachment / analysis_index / analysis_detail / disclosure_search / disclosure_detail`。附件以 `{ filename, bytes, contentType, base64 }` 返回，可由插件通过 `ctx.export.save({ encoding: 'base64' })` 落盘（导出格式新增 `pdf / xls / doc / docx / zip`）。`workbench.chinabond-shch` 是该通道的完整参考实现。
- `chinabond` 的 `index_duration` 动作用于“成交平均久期估算”：内核以固定端点 `https://yield.chinabond.com.cn/cbweb-mn/indices/singleIndexQueryResult`、固定查询串（`qxlxt=00`、`zslxt=PJSZFJQ,PJXJLFJQ,ZSZSZ`、`lx=1`、`locale=zh_CN`）与空请求体 POST 访问中债指数公开接口；`payload` 只接受 `{ indexId }`，且必须是内核白名单中的 7 个指数之一（国债、地方政府债、国开行 / 农发行 / 进出口行、商业银行、企业债），其余 `indexid`、任意 URL 或额外参数一律拒绝；返回 `{ indexId, indexName, data }`，`data` 为官方 JSON 原样（`PJSZFJQ_00` 平均市值法久期、`PJXJLFJQ_00` 平均现金流法久期、`ZSZSZ_00` 指数上日总市值（亿元），键为 UTC 毫秒时间戳；该字段取上一交易日的市值，用于政策性银行债三家指数久期的市值加权）。该动作免登录、不绕过任何付费或权限。
- 每个插件面板都应注册随机实例：在 `useEffect` 中调用 `ctx.examples.register('<panelId>', [...])`；实例的 `apply` 负责填入参数并实际执行一次。宿主在 `PageHeader` 操作区统一注入按钮，连续点击会尽量避开上一条，并通过 toast 说明本次实例。未用 `PageHeader` 的旧插件不会自动获得该按钮。

### 数据隔离

- 命名空间固定为 `plugin:<pluginId>`，插件不能传入任意命名空间。
- `ctx.storage.*` 的 `collection` 必须出现在清单 `contributes.data[].collection` 中，否则抛出 `collection_not_declared`。
- 运行时封装保证插件拿不到 `bridge.invoke` 或数据库连接，只能通过上下文访问数据。

### 任务处理器约定

- 处理器是一个 JS 闭包，**不会**序列化保存。应用重启或插件停用后，账本里遗留的未完成任务会被安全标记为失败，处理器不可恢复。
- 在可重试任务中抛出普通错误即可触发自动重试；收到 `helpers.signal.aborted` 时应尽快停止工作并退出。
- 每次重试 `attempt` 递增；可据此实现“首次故意失败”的示例（见 `plugins/lab/index.tsx`）。
- 进度值夹取在 0–1 之间；`message` 只保留前 300 字符。

### 事件

- 频道自动加前缀 `plugin:<pluginId>:`，不同插件互不串扰。
- 插件不能监听壳层事件（如 `tasks:changed`）；这些事件只供壳层页面使用。

## 6. 设计系统约束

插件面板必须使用 `@workbench/ui` 的组件与 token 类，不得：

- 从 `@tauri-apps/*`、壳层内部模块（`@/...`、`../../src/...`）导入；
- 导入 `react` / `react-dom` / `@workbench/ui` / `@workbench/sdk` 之外的裸包；
- 自带 `.css` / `.scss` / `.less` 文件；
- 在源码中写死 hex / rgb / hsl 颜色，或使用内联 `style={{ ... }}` 对象。

`npm run check:boundaries` 会扫描每个插件包并报告违规。可直接使用的布局原语包括 `wb-page`、`wb-stack`、`wb-row`、`wb-grid-2`、`wb-list`、`wb-list-item`、`wb-muted`、`wb-text`。

## 7. 导出与智能复制

```ts
const table = {
  columns: [{ key: 'title', label: '标题' }],
  rows: items.map((item) => ({ title: item.title })),
};
const content = buildMarkdownDocument({
  title: '报告',
  summary: '生成时间：……',
  table,
  footer: '由插件通过统一导出层生成。',
});
const file = await ctx.export.save({ filename: 'my-report', format: 'md', content });
// file.path 位于本机数据目录 exports/ 下

await ctx.export.copy('| 名称 | 数量 |\n| --- | --- |\n| A | 2 |', { mode: 'table' });
// 剪贴板得到 TSV：名称\t数量\nA\t2
```

- `filename` 可以不含扩展名，内核按 `format` 追加并自动处理重名。
- 二进制格式（xlsx）由 `tableToXlsxBase64` 生成 base64，再以 `encoding: 'base64'` 交给内核。

## 8. 示例与测试

- 完整参考实现：`apps/desktop/plugins/lab/`（清单 + 面板 + 命令 + 故意首次失败的任务）。
- 首个业务插件：`apps/desktop/plugins/tonghuashun/`（同花顺数据；侧栏只有 `console` 一个面板入口，进入后在插件内切换「API Key」/「Token」通道，凭据分开配置，当前通道的实例注册到 `console` 的随机实例池）；端到端测试：`tests/e2e/tonghuashun.spec.ts`。
- 第二业务插件：`apps/desktop/plugins/qeubee/`（QB 数据；侧栏只有 `console` 一个入口，读取 qeubee MCP 授权 API 清单并按 `getApiDetail` 动态构建参数表单，`queryData` 查询；说明见 `docs/qeubee-plugin.md`，端到端测试：`tests/e2e/qeubee.spec.ts`）。
- 脚手架模板：`scripts/create-plugin.mjs`。
- 校验清单与导出工具的单元测试：`packages/sdk/tests/sdk.test.ts`。
- 端到端链路测试（启用、授权、调整权限、任务重试、数据、导出、停用与恢复）：`tests/e2e/workbench.spec.ts`。

## 9. 兼容性与演进

- 当前本体 / 运行时版本 `0.2.2`（内核契约 `0.2.0`）；插件通过 `kernel` 范围声明兼容性。内核升级时先扩展运行时以同时支持新旧契约，再收紧范围。插件包版本另见 `apps/desktop/plugins/bundle.json`，与本体版本独立。
- 新增贡献点、权限或上下文方法属于契约变更：需要同步更新 `packages/sdk/src/contracts.ts`、`runtime.ts`、`apps/desktop/src/core/pluginRuntime.ts`、本文件与模板。
- 外部插件包（独立分发、运行时安装）尚未实现；接口设计已把清单、模块与上下文解耦，后续可在保持清单形状不变的前提下替换模块加载与隔离方式。
