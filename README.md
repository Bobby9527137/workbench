# Workbench

本地优先、插件化、跨 macOS / Windows 的桌面工作平台**底座**。它本身不内置任何具体业务工具——把壳层、统一设计系统、插件运行时、本地数据总线、输入层、模板导出、任务与日志收拢成一套可复用契约，让后续工具通过清单接入，而不是各自造界面、各自存数据。

- **公开仓库**：[GitHub · Bobby9527137/workbench](https://github.com/Bobby9527137/workbench) · [GitCode · Keen-neeK/workbench](https://gitcode.com/Keen-neeK/workbench)
- **v0.1.0 安装包**：[GitHub Releases · v0.1.0](https://github.com/Bobby9527137/workbench/releases/tag/v0.1.0) · [GitCode Releases · v0.1.0](https://gitcode.com/Keen-neeK/workbench/releases/tag/v0.1.0)（Windows NSIS、macOS Apple Silicon / Intel 的 DMG 与 ZIP 均已构建发布）
- **双源同步**：GitHub `Bobby9527137/workbench` 与 GitCode `Keen-neeK/workbench` 均已公开，v0.1.0 源码、标签与 Release 附件（Windows / macOS）双源一致；GitHub Actions 已配置自动镜像凭据。
- 默认外观：**浅色冷灰** + 浅灰底应用图标；长期数据为本地 JSON 文件，SQLite 仅保存运行时状态。

![Workbench 默认浅色冷灰外观](docs/screenshots/overview-light.png)

> 默认外观为**浅色冷灰**（浅灰底 + 中性灰层级 + 余烬强调色），应用图标同步改为浅灰底。以上与下方截图均来自真实 Tauri 2 桌面构建（Windows x64，自定义标题栏与 Rust 内核，非浏览器模拟）；深色主题截图见 [docs/screenshots/overview-dark.png](docs/screenshots/overview-dark.png)。

| 插件中心 | 底座实验室 |
| --- | --- |
| ![插件中心](docs/screenshots/plugins.png) | ![底座实验室](docs/screenshots/lab.png) |
| **任务队列** | **本地数据** |
| ![任务队列](docs/screenshots/tasks.png) | ![本地数据](docs/screenshots/data.png) |
| **输入收件箱** | **命令面板** |
| ![输入收件箱](docs/screenshots/inputs.png) | ![命令面板](docs/screenshots/palette.png) |

## 它是什么

- **桌面壳层**：Tauri 2 + React 19 + TypeScript + CSS，自定义标题栏、统一侧边栏、命令面板（`Ctrl/⌘ + K`）、设置、通知与弹窗。
- **统一 UI 设计系统**：`@workbench/ui` 提供设计 token（颜色 / 字体 / 字号 / 间距 / 圆角 / 阴影 / 动效）与语义化组件；**默认浅色冷灰主题**（含浅灰底应用图标），另有深色主题、4 套强调色与舒适 / 紧凑密度。页面只保留标题、关键指标与主操作；侧栏分类标题与导航项同字号（14px，以字重区分）；字段与标题的次要说明统一收进可悬浮 / 点击的小问号 `HelpTip`。
- **Harness 内核（Rust）**：窗口、设置、插件状态、JSON 文件数据总线、SQLite 运行时库、输入、导出、任务账本、日志、更新检查，按模块拆分，命令契约稳定。
- **插件运行时**：清单校验 → 内核版本兼容检查 → 权限确认 → 激活 / 停用 → 贡献面板与命令。实现与清单不一致会在激活前被拒；插件操作被权限与命名空间约束。
- **示例插件 `workbench.lab`（底座实验室）**：不是业务工具，用来真实跑通权限、数据集合、事件、可重试任务、导出与智能复制链路。
- **本地数据**：长期数据（数据记录、输入收件箱、导出）落盘为可读 JSON / 文本文件；SQLite 仅保存设置、插件状态、任务与日志等运行时状态。无账号、无云同步、无远端存储、无系统级全局快捷键。
- **开发脚手架**：`npm run plugin:new -- <slug>` 生成符合契约的新插件包；`npm run check:boundaries` 阻止插件绕开设计系统。
- **发布流水线**：`.github/workflows/release.yml` 构建 Windows NSIS 安装包与 macOS ad-hoc 签名 DMG / ZIP，发布 GitHub Release，并可按配置镜像到 GitCode Release。

## 它目前不是什么

- 不包含具体业务工具、金融终端、行情/选股/文本业务解析。
- 不包含账号、云同步、远程数据存储或遥测上传。
- 不注册全局快捷键；仅使用应用内 `Ctrl/⌘ + K`。
- 不提供插件在线市场或运行时下载安装；当前插件作为 `apps/desktop/plugins/<slug>/` 源码包随应用构建，启用/停用与权限配置即时生效。
- 更新检查目前**只读检查并提示**，不自动下载安装；代码签名使用 ad-hoc / 未配置商业证书。

## 已实现能力

| 层 | 实现 |
| --- | --- |
| 桌面壳层 | 无边框窗口 + 自定义窗口控制、标题栏、可折叠侧栏、命令面板、页面错误隔离、启动页与错误页 |
| UI 设计系统 | `packages/ui`：tokens.css、布局原语、20+ 组件（按钮、输入、开关、徽标、卡片、表格、Tabs、分段控件、Dialog、Tooltip、Toast、进度条等） |
| 内核模块 | `apps/desktop/src-tauri/src/kernel/`：`window`、`settings`、`plugins`、`data`、`inputs`、`exports`、`tasks`、`logs`、`update`、`clipboard_watch`、`system` |
| 长期存储 | 本地 JSON 文件：`records/<命名空间>/<集合>/<记录>.json` 与 `inbox/<输入>.json`；可直接阅读、备份、迁移；目录与文件名做逃逸/非法字符防护 |
| 运行时存储 | SQLite schema v2：仅 `settings`、`plugin_states`、`tasks`、`logs`；WAL；参数化查询；自动把 v1 的 records / inputs 迁出为 JSON 文件后降表 |
| 插件运行时 | 清单解析/校验、semver 内核范围、模块导出校验、生命周期钩子、权限即时生效、数据集合白名单、插件事件前缀、命令/面板动态注册、停用清理 |
| 输入层 | 手动文本补注、文件导入（文本读前 512 KB、二进制仅元数据）、系统剪贴板手动捕获（60 秒去重）、桌面端可选的剪贴板后台监听（默认关闭） |
| 输出层 | Markdown / CSV / TSV / JSON / XLSX / HTML / TXT 渲染、智能复制（plain / markdown / single-line / table→TSV）、文件名清理与冲突去重 |
| 任务层 | 持久化任务账本、最多 2 并发、进度上报、自动重试（1s → 2s → 4s）、AbortController 取消、重启遗留任务安全收敛、手动重试与清理 |
| 日志 | 内核 / 壳层 / 插件日志落库、实时事件、级别与全文筛选、JSON 导出、清空（保留审计记录）、超 10,000 条自动裁剪到 8,000 条 |
| 更新 | 读取构建时配置的 GitHub / GitCode Release 源，版本比较与平台资产匹配；未配置时明确提示 |
| 工程化 | TypeScript strict、Vitest（SDK 13 项）、Rust 单元测试（13 项）、Playwright E2E（6 条）、架构边界检查、插件脚手架、CI 与发布工作流 |

## 架构总览

```mermaid
flowchart TB
  subgraph Shell["桌面壳层 · apps/desktop（React + TypeScript）"]
    TB[TitleBar / Sidebar] --> Host[视图宿主 + 错误边界]
    Host --> Core[核心页面：概览 / 输入 / 数据 / 插件 / 任务 / 日志 / 设置]
    Host --> Panels[插件面板]
    Palette[命令面板] --> Runtime
    Runtime[插件运行时 pluginRuntime] --> Panels
    Runtime --> TaskMgr[任务执行器 TaskManager]
    Runtime --> Bus[事件总线 eventBus]
    Core --> Bridge[bridge.ts 类型化 IPC]
    TaskMgr --> Bridge
    Runtime --> Bridge
  end

  subgraph UI["统一设计系统 · @workbench/ui"]
    Tokens[Design Tokens] --> Components[基础组件 + 布局原语]
  end

  subgraph SDK["插件契约 · @workbench/sdk"]
    Manifest[Manifest 校验] --> Contract[PluginContext 类型]
    ExportHelpers[导出格式化 / 智能复制]
  end

  subgraph Kernel["Harness 内核 · Rust / Tauri 2"]
    Window[window]
    Settings[settings]
    Plugins[plugins]
    Data[data]
    Inputs[inputs + clipboard_watch]
    Exports[exports]
    Tasks[tasks]
    Logs[logs]
    Update[update]
    SQLite[(SQLite · 运行时状态)]
    Files[(records / inbox / exports · JSON 文件)]
    Data --> Files
    Inputs --> Files
    Exports --> Files
    Plugins --> SQLite
    Settings --> SQLite
    Tasks --> SQLite
    Logs --> SQLite
    Update -. HTTPS 只读检查 .-> Feeds[GitHub / GitCode Release API]
  end

  Shell --> UI
  Shell --> SDK
  Bridge --> Kernel
```

更完整的分层、数据库 schema、任务状态机与关键设计决策见 [docs/architecture.md](docs/architecture.md)。

## 快速开始

要求：Node.js ≥ 22；桌面端另需 Rust stable 与平台工具链（Windows：MSVC Build Tools + WebView2；macOS：Xcode Command Line Tools）。

```bash
npm install

# 1) 浏览器预览（内置与桌面同构的预览后端，数据保存在 localStorage）
npm run dev
# 打开 http://127.0.0.1:1420

# 2) 桌面开发窗口（Tauri 2 + Rust 内核 + JSON 文件存储 + SQLite 运行时）
npm run desktop:dev

# 3) 构建 Windows NSIS 安装包
npm run desktop:build
# 产物位于 <target>/release/bundle/nsis/*.exe，或使用发布工作流收集的 release/
```

> 路径提示：如果仓库所在路径包含中文等非 ASCII 字符，`npm run tauri` / `npm run desktop:build` / `npm run test:rust` 的包装脚本会自动把 `CARGO_TARGET_DIR` 指向系统临时目录下的 ASCII 路径，避免 MSVC `cl.exe D8050`。可用 `CARGO_TARGET_DIR` 环境变量显式覆盖。

### 常用脚本

| 脚本 | 作用 |
| --- | --- |
| `npm run dev` | 启动 Vite 浏览器预览（`127.0.0.1:1420`） |
| `npm run build:web` | 类型检查并构建 Web 产物到 `apps/desktop/dist` |
| `npm run desktop:dev` | 启动 Tauri 桌面开发窗口 |
| `npm run desktop:build` | 构建 Windows NSIS 安装包 |
| `npm run typecheck` | 检查桌面端与 SDK |
| `npm run check:boundaries` | 检查插件导入边界、设计 token 纪律与分层依赖 |
| `npm run test:sdk` | 运行 SDK 清单 / 导出 / 智能复制单元测试 |
| `npm run test:rust` | 运行 Rust 内核单元测试 |
| `npm run test:e2e` | 运行 Playwright 浏览器预览端到端测试 |
| `npm run test` | SDK + Rust + E2E 全量验证 |
| `npm run verify` | 类型检查 + 架构边界 + SDK 测试 |
| `npm run plugin:new -- <slug>` | 生成新插件脚手架（支持 `--name` `--author` `--id`） |
| `npm run tauri -- <args>` | 透传 Tauri CLI（自动处理 Cargo 路径） |
| `npm run cargo -- <args>` | 透传 Cargo（自动处理 Cargo 路径） |

## 目录结构

```text
WorkStation/
├─ apps/desktop/
│  ├─ plugins/lab/                 # 示例插件 workbench.lab（plugin.json + index.tsx）
│  ├─ src/
│  │  ├─ components/               # TitleBar、Sidebar、CommandPalette、BootScreen、ErrorBoundary
│  │  ├─ core/                     # pluginRuntime、taskManager、eventBus、bootstrap、navigation
│  │  ├─ lib/                      # bridge（Tauri IPC + 浏览器预览后端）、mockBackend、pluginRegistry、format
│  │  ├─ state/uiStore.ts          # 壳层状态、外观应用、设置持久化
│  │  ├─ styles/                   # 壳层与页面样式（只消费设计 token）
│  │  └─ views/                    # 概览、输入、数据、插件、任务、日志、设置
│  └─ src-tauri/
│     ├─ src/kernel/               # Rust 内核模块
│     ├─ src/files.rs              # 长期记录文件存储（records/*.json）
│     ├─ src/storage.rs            # SQLite 运行时 schema v2、设置、统计
│     ├─ src/tests.rs              # 内核与 v1→v2 迁移单元测试
│     ├─ capabilities/             # Tauri 权限（窗口控制）
│     ├─ icons/                    # 应用图标（icon.ico / icon.icns / png）
│     └─ update-sources.json       # 构建期更新源配置（默认空）
├─ packages/
│  ├─ ui/                          # @workbench/ui 设计系统
│  └─ sdk/                         # @workbench/sdk 契约、清单校验、导出与智能复制
├─ plugins 脚手架                   # scripts/create-plugin.mjs
├─ scripts/                        # 边界检查、Cargo/Tauri 包装、更新源配置、GitCode 发布
├─ tests/e2e/                      # Playwright 端到端测试
├─ docs/                           # 架构、插件契约、设计系统、安装与发布文档
└─ .github/workflows/              # CI 与 Release 流水线
```

## 数据与隐私

- 桌面端数据目录（Tauri `app_data_dir`）：Windows 通常为 `%APPDATA%\dev.workbench.desktop`，macOS 为 `~/Library/Application Support/dev.workbench.desktop`；可用 `WORKBENCH_DATA_DIR` 覆盖。
- `records/`：**长期数据**。每个数据记录一个可读 JSON 文件，路径为 `records/<命名空间各段>/<集合>/<id>.json`；修改会保留 `createdAt` 并递增 `revision`。
- `inbox/`：**长期数据**。每条输入一个 JSON 文件，包含正文、元数据、指纹与时间；剪贴板去重按 60 秒窗口扫描文件完成。
- `exports/`：**长期数据**。Markdown、CSV、XLSX、JSON 等导出文件；文件名由内核清理并自动避免覆盖。
- `workbench.sqlite3`：**运行时状态**，不保存长期业务内容。仅包含设置、插件状态与授权、任务账本与操作日志（WAL 模式，schema v2）。
- 旧 v1 数据库启动时会把 `records` / `inputs` 导出为上述 JSON 文件并删除这两张 SQLite 表，再升级到 v2；重复启动幂等。
- 浏览器预览：使用 `localStorage` 的 `workbench.preview.v1` 模拟长期文件与运行时库 + 外观首帧缓存键 `workbench.cache.*`，仅用于开发与演示。
- 没有任何遥测、账号或上传逻辑。唯一的外发请求是用户点击「检查更新」时读取 Release 元数据。

## 发布与安装

- Windows：见 [docs/install-windows.md](docs/install-windows.md)（当前仓库已本地构建 `dist/installers/` 下的 NSIS 安装包，未配置商业代码签名证书）。
- macOS：见 [docs/install-macos.md](docs/install-macos.md)（ad-hoc 签名 + 首次启动引导，DMG 双击拖入 Applications）。
- 发布流程与 GitHub / GitCode 双发布说明：见 [docs/release.md](docs/release.md)。

## 文档

- [架构设计](docs/architecture.md)
- [插件契约与开发指南](docs/plugin-contract.md)
- [设计系统](docs/design-system.md)
- [Windows 安装与首次启动](docs/install-windows.md)
- [macOS 安装与首次启动](docs/install-macos.md)
- [发布手册](docs/release.md)

## 当前阶段与后续方向

当前版本 `0.1.0` 的目标是**把底座立住**：契约、隔离、设计一致性、数据与任务闭环、可验证的示例插件与可重复的构建发布流程。后续在底座稳定后，按需求逐个接入工具插件，再考虑：

- 插件外部包安装 / 升级 / 卸载与进程隔离（Python sidecar 作为可选计算层）；
- 更新下载与安装（Tauri Updater 签名清单）以及 Developer ID / Authenticode 商业签名；
- 更多模板引擎与导出格式（由插件通过统一导出层扩展）。

详细边界见 [docs/architecture.md](docs/architecture.md#范围与后续)。
