# 架构设计

> 版本：Foundation 0.3.0 · 内核契约 `0.2.0` · 插件契约 `v0.2` · Agent 契约 `workbench.agent/v1 (0.3)`

## 1. 定位与原则

Workbench 是一个本地优先的桌面工作平台**底座**。它不实现具体业务工具，而是定义并承载：

1. **统一壳层与体验**：用户只面对一套侧边栏、命令面板、面板容器、设置、弹窗、通知与表格。
2. **统一契约**：工具通过插件清单与 `PluginContext` 接入，不能绕开权限、数据总线与设计系统。
3. **本地优先**：长期数据（记录、输入、导出）以可读文件保存在本机 `records/`、`inbox/`、`exports/`；SQLite 只承担设置、插件状态、任务与日志等运行时状态，不依赖云端，不上传业务数据。
4. **稳定边界**：内核模块、插件运行时、设计系统、SDK 分包；后续工具接入不需要改动壳层或基础能力。

四类设计约束：

- **契约先于实现**：清单声明什么，运行时才注册什么；缺实现的面板 / 命令会让插件在激活前被拒绝。
- **能力按权限授予**：数据、任务、事件、导出、剪贴板均检查用户授予的权限；数据只能访问清单声明的集合与专属命名空间。
- **外观只消费 token**：壳层、页面与插件面板共用 CSS 变量；`check:boundaries` 阻止插件硬编码颜色、内联样式与自带 CSS。
- **任务账本与执行分离**：Rust 持久化状态机与退避时间，前端执行器持有闭包、并发与 `AbortController`；应用重启后的幽灵任务被安全标记失败。

## 2. 分层结构

```text
┌─────────────────────────────────────────────────────────────────────┐
│ 桌面壳层  apps/desktop/src                                           │
│  TitleBar · Sidebar · CommandPalette · View Host · ErrorBoundary    │
│  核心页面：概览 / 输入 / 数据 / 插件中心 / 任务 / 日志 / 设置          │
├───────────────────────────────┬─────────────────────────────────────┤
│ 统一设计系统 packages/ui       │ 插件契约 packages/sdk               │
│ tokens.css + 布局原语 + 组件   │ 类型 · 清单校验 · 导出/智能复制工具   │
├───────────────────────────────┴─────────────────────────────────────┤
│ 插件运行时 apps/desktop/src/core/pluginRuntime.ts                    │
│  清单校验 → 同步状态 → 兼容性检查 → 权限上下文 → 生命周期 → 贡献注册   │
│  事件总线 eventBus · 命令/面板贡献 · 任务执行器 taskManager           │
├─────────────────────────────────────────────────────────────────────┤
│ Harness 内核（Rust / Tauri 2）apps/desktop/src-tauri/src/kernel/     │
│  system · window · settings · plugins · data · inputs · exports      │
│  tasks · logs · update · clipboard_watch                             │
├─────────────────────────────────────────────────────────────────────┤
│ 本地存储：长期 JSON 文件（records / inbox / exports）+ SQLite 运行时 + 系统剪贴板 │
└─────────────────────────────────────────────────────────────────────┘
```

桌面端前端通过 `src/lib/bridge.ts` 的类型化 `Backend` 接口访问内核。`bridge.ts` 在 Tauri 环境调用 `invoke`；在浏览器预览环境切换到 `createMockBackend()`（localStorage 模拟），让 UI、插件运行时与端到端测试可以脱离原生窗口运行。浏览器预览会在标题栏与日志中明确标注 `BROWSER PREVIEW`，不冒充桌面文件存储与 SQLite 运行时。

## 3. 桌面壳层

- **自定义标题栏**：无边框窗口（`decorations: false`）。左侧品牌区与侧栏同宽，中间为命令面板触发按钮，右侧为任务队列快捷入口、主题切换与窗口控制（仅 Tauri 环境显示）。
- **侧栏**：本地工作区标识、工作区页面、工具插件（由运行时动态贡献，初始显示“尚未启用工具插件”提示）、运行页面、平台页面、本地优先状态卡、折叠按钮。折叠状态保存在 `ui.sidebarCollapsed`。
- **命令面板**：`Ctrl/⌘ + K` 仅应用内生效。搜索页面、壳层操作与已启用插件贡献的命令；支持方向键、回车与 Esc。插件命令在执行失败时由面板捕获并弹出错误通知。
- **视图宿主与错误隔离**：核心页面通过 switch 渲染；插件面板按 `panel:<pluginId>:<panelId>` 查找组件与当前上下文。主内容区、插件面板与分支错误均有错误边界，避免单个插件渲染失败拖垮壳层。
- **外观系统**：默认**浅色冷灰**主题（浅灰底、中性灰表面、冷灰文字，应用图标同为浅灰底）+ 余烬 / 钴蓝 / 苔绿 / 鸢尾 4 套强调色 + 两档密度；设置仍提供“跟随系统 / 浅色 / 深色”。`applyAppearance` 将 `data-wb-*` 属性写到 `<html>`，使 Radix Portal（Dialog / Toast / Tooltip）同样继承 token；外观偏好同时缓存到 `workbench.cache.*` 仅用于首帧防闪烁。
- **窗口控制**：最小化 / 最大化 / 关闭通过 `@tauri-apps/api/window` 调用；`capabilities/default.json` 只授予主窗口必要的窗口权限。

## 4. 统一设计系统（`packages/ui`）

- **唯一色彩来源**：`src/styles/tokens.css` 定义主题、强调色、字体、字号、间距、圆角、阴影、层级、动效与控件尺寸；其它 UI 样式只能 `var(--wb-*)` 或 `color-mix(...)`。`check:boundaries` 会拒绝非 `tokens.css` 样式文件里的硬编码颜色。
- **组件**：Button、IconButton、Field、Input、Textarea、Select、Switch、SwitchRow、CheckboxRow、Badge、Card、PageHeader、SectionHeading、HelpTip、EmptyState、Callout、Progress、Spinner、Kbd、CodeBlock、DataTable、Tabs、SegmentedControl、Dialog、Tooltip、Toaster / toast、Icon 注册表。
- **信息密度**：页面顶部只保留标题、关键状态与主操作；帮助文字放在标题或字段旁的小问号 Tooltip；空状态只给一句短引导，破坏性确认保留必要后果说明。侧栏分类标题与导航项同为 14px，以 600 字重与次级色建立层级。
- **布局原语**：`wb-page`、`wb-stack`、`wb-row`、`wb-grid-2`、`wb-list`、`wb-list-item`、`wb-muted`、`wb-text`，供插件面板直接复用统一间距与排版。
- **图标注册表**：插件清单只引用 `Icon` 名称，运行时安全回退到 `Puzzle`，不允许插件注入任意 SVG。

详见 [design-system.md](design-system.md)。

## 5. 插件运行时

### 5.1 发现与校验

`src/lib/pluginRegistry.ts` 使用 `import.meta.glob` 在构建期发现 `apps/desktop/plugins/*/plugin.json` 与对应 `index.tsx`。运行时对每个包执行：

1. `parseManifest`（`@workbench/sdk`）校验字段、ID 规则、semver 范围、权限声明、贡献点与重复 ID。
2. 校验 `entry === "index.tsx"`；清单无效的包以“无效清单”卡片展示，无法启用。
3. 校验内核范围 `isKernelCompatible(manifest, KERNEL_VERSION)`；不兼容时状态为 `incompatible`，不加载模块。

### 5.2 契约强制

- 面板：清单 `contributes.panels[].id` 必须能在模块的 `panels` 映射中找到函数组件。
- 命令：清单 `contributes.commands[].id` 必须能在模块的 `commands` 映射中找到处理函数。
- 数据：清单 `contributes.data[].collection` 声明集合白名单；`ctx.storage` 对其他集合直接抛出 `collection_not_declared`。
- 导出与图标：清单声明形式与格式；未知贡献点会在清单校验阶段被拒绝。

### 5.3 生命周期

```text
discovered → disabled ──enable(权限草稿)──▶ enabling ──▶ active
                 ▲                             │             │
                 └──── disable() ◀─ disabling ◀┘             │ 渲染/激活异常
                 ▲                                           ▼
                 └──────────────── disabled ◀── error ◀──────┘
incompatible：只读展示，不进入启用流程
```

- `enable(id, grantedPermissions)`：规范化权限（必需权限强制包含）→ 调用后端 `plugin_set_enabled` 持久化 → 加载模块并校验导出 → 构建 `PluginContext` → 调用 `module.activate(ctx)` → 注册面板与命令到壳层。任意一步失败则状态设为 `error` 并写入日志。
- `disable(id)`：从壳层移除贡献 → 调用 `module.deactivate(ctx)` → 逆序执行清理函数 → 持久化停用。数据与权限配置保留；若当前正在查看该插件的面板，自动回到概览。
- `reloadAll()`：全部停用后重新按持久化状态装载，用于开发与故障恢复。
- 权限保存在后端 `plugin_states`；运行中的插件上下文动态检查当前授权，修改立即生效，无需重启插件。

### 5.4 PluginContext 能力

| 能力 | 权限要求 | 行为 |
| --- | --- | --- |
| `storage.list/get/put/delete/clear` | `storage` | 仅访问 `plugin:<id>` 命名空间与清单声明的集合 |
| `tasks.run/list/cancel` | `tasks` | 提交处理器、查看本插件任务；取消前校验任务归属 |
| `events.emit/on` | `events` | 事件名自动加 `plugin:<id>:` 前缀；取消订阅函数同时进入停用清理列表 |
| `export.save` | `export` | 清理文件名后调用统一导出层，写入本机 `exports/` |
| `export.copy` | `clipboard` | 先 `formatSmartCopy` 规范化，再写入系统剪贴板 |
| `notifications.toast` | 无 | 使用统一 Toast 组件 |
| `logger.*` | 无 | 写入本地日志，来源固定为 `plugin:<id>` |
| `navigation.openPanel` | 无 | 只能跳转到当前插件清单中声明的面板 |

缺少权限时抛出 `BridgeError('permission_denied', ...)`，插件面板与命令需自行展示错误或由命令面板统一提示。

### 5.5 模块路径与后续外部包

v0.1 的插件包位于 `apps/desktop/plugins/<slug>/`，随应用一起构建。运行时接口已经按“清单 + 模块 + 上下文 + 权限”解耦；后续增加外部插件安装时，可在不改变契约的情况下将 `pluginRegistry` 的发现来源替换为本地插件目录，并在独立 WebView / 进程中加载模块。**本版本未实现外部运行时安装、升级、卸载与进程隔离。**

## 6. Harness 内核（Rust）

| 模块 | 文件 | 职责 |
| --- | --- | --- |
| system | `kernel/system.rs` | `system_bootstrap`：版本、平台、数据目录、DB 大小等启动信息 |
| window | `kernel/window.rs` | `window_snapshot`：最大化 / 全屏 / 焦点状态 |
| settings | `kernel/settings.rs` | 设置 JSON 读写；同步剪贴板监听开关 |
| plugins | `kernel/plugins.rs` | 插件状态同步、启停、授权列表持久化 |
| data | `kernel/data.rs` | 文件数据总线命令、统计与变更日志（代理到 `files.rs`） |
| inputs | `kernel/inputs.rs` | 输入 JSON 文件读写、去重、剪贴板捕获与事件广播 |
| files | `src/files.rs` | 长期记录文件存储：路径校验、原子写入、检索、统计 |
| clipboard_watch | `kernel/clipboard_watch.rs` | 可选后台轮询剪贴板；启用后的首次读取仅建立基线 |
| exports | `kernel/exports.rs` | 文件名清理、路径逃逸防护、重名去重、UTF-8 / base64 写入、文件列表 |
| tasks | `kernel/tasks.rs` | 任务状态机、认领、进度、重试退避、取消、重启收敛、清理 |
| logs | `kernel/logs.rs` | 日志落库、10,000 条阈值裁剪、事件广播、筛选查询 |
| update | `kernel/update.rs` | Release 源读取、版本比较、平台资产匹配、只读检查结果 |

`state.rs` 负责数据目录、旧库迁移、SQLite 连接（WAL / busy_timeout / synchronous=NORMAL）与启动时间；`storage.rs` 负责运行时 schema、设置与统计；`files.rs` 负责长期记录的文件存储与路径防护。所有 SQL 使用参数绑定；命名空间、集合名与记录 ID 都会经过字符集、长度与尾部点号校验并编码为安全路径段，拒绝 `..`、斜杠与非法文件名。

### 6.1 错误模型

命令统一返回 `Result<T, AppError>`，其中 `AppError { code, message }` 序列化给前端。前端 `BridgeError` 保留 `code` 与 `message`，`describeError` 负责把 IPC 错误对象转换成用户可读文案。

## 7. 本地存储：JSON 长期文件 + SQLite 运行时

**分界原则**：用户内容属于长期数据，用可直接阅读、复制、备份的 JSON 文件保存；SQLite 不保存业务内容，只保存应用运行时所需的配置与账本。

### 7.1 长期文件（`records/`、`inbox/`、`exports/`）

```text
<data_dir>/
├─ records/
│  └─ plugin/
│     └─ workbench.lab/
│        └─ probes/
│           └─ <record>.json      # DataRecord（id / namespace / collection / data / createdAt / updatedAt / revision）
├─ inbox/
│  └─ <inputId>.json              # InboxFile（内容、kind/source/title/mime、contentHash、metadata、createdAt）
├─ exports/
│  └─ <文件名>.md|.csv|.xlsx|.json
├─ plugins/
└─ workbench.sqlite3              # 运行时库（不含 records / inputs）
```

- **记录集合**：`<records>/<namespace 各段>/<collection>/<id>.json`。`plugin:workbench.lab` 映射为 `plugin/workbench.lab` 目录；冒号编码为 `~` 以兼容 Windows，非法字符与路径穿越在进入文件系统前被拒绝。
- **写入**：先写同目录临时文件，再替换目标文件；已有记录保留 `createdAt` 并递增 `revision`。读取支持单条、按命名空间/集合、全文搜索、分页；单个损坏文件在列表扫描时跳过，不让整个数据浏览器不可用。
- **输入收件箱**：每条输入一个 JSON；剪贴板 60 秒去重扫描近期文件中的 `contentHash` 完成。
- **统计**：数据页与设置页分别展示长期文件字节数（records + inbox）和 SQLite 运行时字节数，二者不混在一起。
- **浏览器预览**：没有真实文件系统，长期文件与运行时库都模拟在 `localStorage` 中，并在界面与日志标注 `BROWSER PREVIEW`。

### 7.2 SQLite 运行时（schema v2）

```sql
PRAGMA user_version = 2;
settings(key PK, value JSON, updated_at)                                  -- 外观与壳层偏好
plugin_states(plugin_id PK, enabled, granted_permissions JSON, ...)       -- 插件启停、授权与安装版本
tasks(id PK, plugin_id, title, status, progress, message, error, attempts, max_attempts, payload, result,
      cancel_requested, next_retry_at, created_at, updated_at, finished_at)
logs(id AUTOINCREMENT, ts, level, source, event, message, detail JSON, plugin_id)
```

- 不包含 `records` 与 `inputs` 表。
- **v1 → v2 迁移**：启动时若 `user_version = 1`，先把旧 `records` 与 `inputs` 行按原始 id、版本与时间写入 JSON 文件，再在同一事务中删除这两张表并把版本升为 2。迁移函数幂等；中途失败时版本保持为 1，下次启动可安全重试。
- 设置、任务状态机与日志的读写语义保持不变；日志仍自动裁剪、清空后追加审计记录。

### 7.3 数据流

```text
插件 ctx.storage —┐
核心数据页 —──────┼─▶ bridge.ts ─▶ data_* 命令 ─▶ files.rs ─▶ records/**/*.json
模块自检 —────────┘                               └─▶ 操作日志（SQLite logs）

输入 / 剪贴板监听 ─▶ inputs.rs ─▶ inbox/*.json；SQLite 只记 logs
设置 / 插件状态 / 任务 / 日志 ─▶ storage.rs ─▶ workbench.sqlite3
```

## 8. 通用输入层

- **手动录入**：标题可选，留空取内容首行；正文必填（文本）。
- **文件导入**：支持一次最多 10 个文件；`metadata` 记录 `name/size/type/lastModified/truncated/binary` 等。
- **剪贴板手动捕获**：`input_capture_clipboard` 读取系统剪贴板文本；内容指纹为 FNV-1a 64 位；同一来源 60 秒内的相同内容去重。
- **后台监听**：设置 `input.clipboardWatch` 为 true 后，后台线程每 700 ms 尝试读取剪贴板。开启后的首次成功读取只建立基线，不采集旧内容；此后文本指纹变化才写入收件箱。默认关闭，可在输入收件箱切换。
- 新输入会写入日志 `input.captured` 并广播 `workbench://input-captured`；壳层据此更新收件箱计数与列表。
- 输入层不做任何业务解析；后续工具可自行消费收件箱内容。

## 9. 模板与导出层

`sdk/src/exports.ts` 提供无 UI 依赖的纯函数：

- `tableToCsv`、`tableToTsv`、`tableToMarkdown`、`tableToHtml`、`tableToXlsxBase64`（xlsx 库按需动态加载）；
- `buildMarkdownDocument`：标题 + 摘要 + 表格 + 页脚；
- `renderExport`、`normalizeFilename`、`formatBytes`；
- `formatSmartCopy(text, mode)`：统一换行（CRLF → LF）、去行尾空白、折叠 3 个以上连续空行为 2 个、去首尾空白；`single-line` 压缩空白；`table` 将 Markdown 表格转为 TSV（正确处理转义竖线 `\|`），无表格时回退为 plain。

导出请求支持 `utf8` 与 `base64` 编码，由内核统一落盘并记录 `export.saved` 日志。

## 10. 任务与日志层

### 10.1 任务状态机

```text
create ─▶ queued ─claim─▶ running ─complete─▶ completed
              ▲              │
              │              ├─fail(attempts < max)─▶ retry_wait ──到期 claim──┐
              │              │                                                     │
              │              └─fail(attempts = max)─▶ failed                       │
              │                                                                     │
              └──────────────── retry ◀──── failed / cancelled ◀── cancel ─────────┘
```

- **声明与账本**：`task_create` 写入 `queued`，保存标题、来源插件、最大尝试次数（1–5，默认 3）与 payload；`task_claim` 只对 queued 或到期的 retry_wait 生效，认领时 `attempts + 1` 并置为 running。
- **进度**：`task_progress` 接受 0–1 浮点并夹取；只有 running 状态会更新。
- **失败与退避**：`task_fail` 在可重试且 `attempts < max_attempts` 时写入 `retry_wait`，`next_retry_at = now + min(30, 2^(attempts-1))` 秒；否则 `failed`。
- **取消**：排队 / 等待重试立即 `cancelled`；运行中仅置 `cancel_requested`，执行器 `AbortController.abort()` 后调用 `task_finish_cancel`。处理器必须响应 `helpers.signal` 才会及时停止。
- **重启恢复**：`task_recover_stale` 在任务执行器初始化时把所有遗留的未完成任务（queued / running / retry_wait）标记为 failed，因为 JS 闭包处理器无法跨进程恢复。
- **前端执行器**：`TaskManager` 维护最多 2 个并发槽、待执行队列、重试定时器与处理器引用。任务进入终态后清理处理器；`failed` / `cancelled` 且处理器仍在内存时允许手动重试，否则 UI 隐藏重试按钮并解释原因。
- 每次状态变更（创建、重试计划、完成、失败、取消、重试请求、恢复）都会写入日志并推送到前端。

### 10.2 日志

- 级别：`debug` / `info` / `warn` / `error`；来源：`kernel.*`、`plugin:<id>`、`kernel.ui`。
- 每次追加后通过 `workbench://log` 广播给前端；日志页订阅事件并延迟约 280 ms 刷新，避免高频写日志时抖动。
- 超过 10,000 条时删除较旧记录，只保留最近 8,000 条；清空日志后会追加一条 `logs.cleared` 审计记录。
- 支持按级别、关键词筛选与导出 JSON（最多 1,000 条当前筛选结果）。

## 11. 更新检查

- 发布源优先级：运行时环境变量 `WORKBENCH_UPDATE_FEEDS` > 构建内置 `src-tauri/update-sources.json`；仅接受 `https://` 源。
- `scripts/configure-update-feeds.mjs` 在发布构建前生成 GitHub 与 GitCode Release API 地址。
- `update_check` 顺序请求各源（8 秒超时、native-tls 使用系统信任库），解析 `tag_name` / `version`，归一化 `v` 前缀与预发布标签后比较 major/minor/patch。
- 匹配当前平台与架构的资产名（`windows` / `x64` / `arm64` / `x86_64` 等），优先返回匹配资产链接，否则返回 Release 页面。
- 返回状态：`up_to_date` / `update_available` / `unconfigured` / `error`；结果写入日志 `update.checked`。目前仅提示，不下载安装。

## 12. 关键设计决策

| 决策 | 理由 | 代价 / 后续 |
| --- | --- | --- |
| 插件随构建期发现，运行时注册 | 在底座阶段获得严格类型、Vite 热更新与零远端代码执行面 | 运行时安装 / 市场需后续隔离加载方案 |
| 长期数据用一记录一 JSON 文件，SQLite 只做运行时库 | 用户可直接阅读、备份、迁移与版本管理长期内容；数据库损坏或清理不影响业务资料 | 大数据量检索依赖文件系统；后续需要索引时应可重建，且不把源数据锁进 SQLite |
| 数据总线仍以「命名空间 / 集合 / 记录」为契约 | 插件无感知底层落盘方式，隔离语义稳定 | 文件目录映射需做路径编码与穿越防护 |
| 权限由插件中心维护，运行时动态检查 | 修改即时生效、无需重启插件 | 权限撤销后插件必须优雅处理 `permission_denied` |
| 任务账本在 Rust、处理器在前端 | 持久化与 UI 闭包解耦，重启不留幽灵任务 | 重启后只能重新发起，不能续跑 |
| 浏览器预览 mock 后端 | 无 Rust 工具链也能预览 UI、跑 E2E、评审设计系统 | 部分能力（后台剪贴板监听、真实 SQLite、更新源）明确降级 |
| 原生 TLS 而非 rustls | 使用系统信任库、减小包体；也规避 Windows 中文路径下 ring 的 C 编译问题 | 依赖操作系统 TLS 实现 |
| 默认浅色冷灰，不预设跟随系统 | 首次打开即呈现用户指定的浅灰工作台，图标与界面一致 | 偏好深色的用户可在设置切换“深色”或“跟随系统” |
| 非 ASCII 项目路径自动切换 Cargo 目标目录 | 规避 MSVC `cl.exe D8050` 导致 SQLite 等 C 编译失败 | 构建产物位于临时目录，需以脚本日志 / `CARGO_TARGET_DIR` 定位 |

## 范围与后续

**本期完成**：壳层、默认浅灰设计系统、内核模块、JSON 长期文件存储（自动迁移 v1 SQLite 记录）、SQLite 运行时、输入收件箱（含可选剪贴板监听）、导出与智能复制、任务与日志、设置与只读更新检查、插件运行时、示例插件、脚手架、测试、CI / Release 工作流与安装文档。

**本期不包含**：

- 任何具体业务工具、金融终端或业务解析逻辑；
- 账号体系、云同步、远程数据存储；
- 系统级全局快捷键；
- 插件市场、外部 `.workbench-plugin` 运行时安装 / 升级 / 卸载；Python sidecar 进程管理仅作为后续可选层；
- 更新包自动下载安装、Developer ID 公证与 EV 代码签名。

后续迭代建议按“需求层 → 契约评审 → 插件实现 → 边界与 E2E 验证 → 发布”的流程逐个接入工具，保持底座契约向后兼容。
