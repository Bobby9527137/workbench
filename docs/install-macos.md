# macOS 安装与首次启动

## 两种下载方式（v0.2.0 起）

从本体 v0.2.0 起，每个 Release 同时提供 **仅下载本体** 与 **本体 + 插件包**；本体版本与插件包版本独立，插件包仅适用于其声明的本体范围：

| 设备 | 仅本体（`core-only`，本体 v0.2.2） | 本体 + 插件包（`with-plugins_0.3.0`，适用本体 `>=0.2.0 <0.3.0`） |
| --- | --- | --- |
| Apple Silicon（M 系列） | `Workbench_0.2.2_core-only_macos-aarch64.dmg` / `.app.zip` | `Workbench_0.2.2_with-plugins_0.3.0_macos-aarch64.dmg` / `.app.zip` |
| Intel Mac | `Workbench_0.2.2_core-only_macos-x64.dmg` / `.app.zip` | `Workbench_0.2.2_with-plugins_0.3.0_macos-x64.dmg` / `.app.zip` |

- 发布后以对应 Release 的 `downloads.json` 为准，其中列出两种下载方式的本体版本、插件包版本、适用本体与逐文件 SHA-256；校验文件为 `SHA256SUMS.txt`。
- 历史 v0.1.0 单包（不含第一方业务插件）仍保留在 [GitHub Releases · v0.1.0](https://github.com/Bobby9527137/workbench/releases/tag/v0.1.0) 与 [GitCode Releases · v0.1.0](https://gitcode.com/Keen-neeK/workbench/releases/tag/v0.1.0)，旧文件名为 `Workbench_0.1.0_macos-*.dmg` / `.app.zip`。
- 双发行版由 `.github/workflows/release.yml` 在 `macos-15-intel` runner 上对 `core` / `full` 构建：x64 原生编译，aarch64 交叉编译，并在签名前用 `lipo -archs` 校验产物架构；随后完成 ad-hoc 签名、`codesign --verify --deep --strict` 与 DMG / ZIP 打包。这样可避开 GitHub 托管 Apple Silicon runner 的容量排队问题。当前 Windows 宿主可直接在桌面 macOS Sonoma 虚拟机中完成 Intel x64 的本地构建与实机验证（见下文）。下载后请按本文走查首次启动。

## 为什么需要首次启动引导

macOS 的 Gatekeeper 要求应用经过 Apple Developer ID 签名并公证（notarization）。当前阶段未配置付费开发者证书，因此发布工作流使用 **ad-hoc 签名**（`codesign --force --deep --sign -`）：

- 应用可以正常在 Apple Silicon 与 Intel Mac 上运行；
- 但从网络下载的 DMG / ZIP 会带隔离属性（quarantine），首次双击可能提示“无法验证开发者”或“Apple 无法检查其是否包含恶意软件”；
- 这是未公证应用的预期提示，不代表应用损坏。

## 安装步骤（优先双击，不要求命令行）

1. 双击下载的 `.dmg`，把 **Workbench** 拖到 `Applications` 文件夹；或双击 `.app.zip` 解压后把 `Workbench.app` 拖入 `Applications`。
2. 在“应用程序”中双击 `Workbench`。
3. 若系统提示无法验证开发者：
   - 打开 **系统设置 → 隐私与安全性**，在“安全性”区域找到被阻止的 Workbench 提示，点击 **仍要打开**；
   - 或回到“应用程序”，按住 `Control` 点击（右键）`Workbench` → **打开** → 在确认框中再次点击 **打开**。
4. 之后即可正常从启动台 / 应用程序双击启动。

## 备用方式（仅当仍提示“已损坏”或无法打开时）

如果系统提示应用“已损坏，无法打开”而无法通过“仍要打开”解决，可在“终端”中移除该应用的隔离属性（只影响 `/Applications/Workbench.app`）：

```bash
xattr -dr com.apple.quarantine /Applications/Workbench.app
```

然后重新双击打开。不要把该命令用于来源不明的应用。

## 数据位置

```text
~/Library/Application Support/dev.workbench.desktop/
├─ records/               # 长期数据：可读 JSON 记录文件
├─ inbox/                 # 长期数据：输入 JSON 文件
├─ exports/               # Markdown / CSV / XLSX 等导出文件
├─ workbench.sqlite3      # 运行时库：设置、插件状态、任务与日志
└─ plugins/
```

- 长期内容保存在 `records/`、`inbox/` 与 `exports/` 的普通文件中，不进入 SQLite；SQLite schema v2 只存运行时状态。

- 所有数据仅保存在本机；无账号、无云同步。
- 可用环境变量 `WORKBENCH_DATA_DIR` 覆盖数据目录。
- 删除 `Workbench.app` 不会自动删除上述数据目录。

## 验证与卸载

- 启动后与 Windows 版功能一致：命令面板 `⌘ + K`、插件中心启用「底座实验室」、任务自动重试、数据导出与输入收件箱。
- 卸载：将 `Workbench.app` 从“应用程序”移到废纸篓；如需同时清除本地数据，手动删除 `~/Library/Application Support/dev.workbench.desktop/`。

## 分发建议

1. 在 GitHub 创建标签（如 `v0.2.2`）触发 Release 工作流；
2. 下载 `release-combined` 中的 `*_macos-aarch64.dmg`、`*_macos-x64.dmg` 与 `SHA256SUMS.txt`；
3. 在 Release Notes 中附上首次启动引导（或直接链接本文档）；
4. 后续如取得 Apple Developer ID，可在工作流中加入 `codesign --options runtime` 与 `notarytool` 公证，届时首次启动将不再出现 Gatekeeper 提示。

## 本地 macOS 虚拟机实机验收（本体 0.2.2 + 插件包 0.3.0，2026-12-24）

在 Windows 11 → WSL2 QEMU/KVM 的 macOS Sonoma 14.8.9（x86_64，4 vCPU / 8 GB）虚拟机内，完成 Intel x64 `with-plugins` 版的本地构建、ad-hoc 签名、打包与真实 App 验收：

- **构建与打包**：Node 22.19.0 / Rust 1.100.1；`npm ci`、`npm run verify`（SDK 13 项）、`npm run test:rust`（21 项）通过；`npm run desktop:build:full` 生成 `Workbench.app`（10.20 MiB，x86_64，`CFBundleShortVersionString=0.2.2`）。`codesign --verify --deep --strict` 通过；`hdiutil verify` 返回 `VALID`。产物：
  - `Workbench_0.2.2_with-plugins_0.3.0_macos-x64.app.zip`：8,004,975 bytes，SHA-256 `7dfc9d1b7d1d576840430140fcd4b79c074e4f14f69cd114112e26f923f84309`
  - `Workbench_0.2.2_with-plugins_0.3.0_macos-x64.dmg`：8,427,331 bytes，SHA-256 `f0e6ad6f13100186a206bb6ff8bf3d339b5cd584d75c47c6acfdd76cd5ab5450`
- **真实 App 验收**（隔离数据目录，未覆盖旧 v0.2.0 应用）：本体概览、输入收件箱、本地数据、任务队列、操作日志、设置全部可达，命令面板能打开中债登插件；插件中心显示 v0.3.0 插件包与 4 个插件，中债登·上清所插件 v0.2.0 完成 network + export 授权。中债登 5 个栏目（统计月报、专项统计、结算日报、研究分析、成交久期估算）与上清所 4 个栏目均加载真实公开数据；成交久期估算显示 2026-12-23 加权值 6.7492 年、覆盖率 99.59%，现金流法 6.9358 年、最近 5 个交易日、逐日切换与 CSV 导出（含“上日总市值（ZSZSZ）”）实测正常；上清所业务分析与评级披露 PDF 下载成功。底座实验室事件/本地数据链路通过；同花顺与 QB 在无密钥时正常显示未配置提示，未写入任何密钥。
- **边界**：本次仅在本机验证 Intel x64；Apple Silicon（aarch64）由 Release 工作流在 `macos-15-intel` runner 上交叉编译、校验架构并签名，未在本 x64 虚拟机运行。未运行仓库级 Playwright `test:e2e`（VM 未安装 Chromium）；真实 App 走查由 QMP 点击与截图完成。未做 Developer ID 签名与公证。

## 历史本地 macOS 虚拟机实机验证（core 0.2.0，2026-12-22）

在 Windows 桌面的 macOS Sonoma 14.8.9（x86_64）QEMU/KVM 虚拟机中完成「本体 + 插件包」的本地构建、安装与启动验证：

- **虚拟机环境**：4 vCPU / 10 GB 内存，Xcode Command Line Tools（Apple clang 16），自行安装 Node v22.19.0、Rust 1.100.1；通过 SSH 传输源码与制品。
- **构建**：`npm ci` → `npm run desktop:build:full`，首次约 7 分 12 秒、后续单入口 UI 增量重建约 3 分 00 秒，生成 `Workbench.app`（10.09 MiB，x86_64，`CFBundleShortVersionString=0.2.0`）。
- **签名与打包**：`codesign --force --deep --sign -` 后 `codesign --verify --deep --strict` 通过（`Signature=adhoc`、`Identifier=dev.workbench.desktop`）；`ditto` 生成 `.app.zip`，`hdiutil` 生成含 `Applications` 链接的 `.dmg`，`hdiutil verify` 通过。
- **安装与运行**：安装到 `~/Applications/Workbench.app` 并启动；插件中心显示「插件包 v0.1.0」与 2 个内置插件（底座实验室、同花顺数据），默认均停用。启用「同花顺数据」后，**侧栏只出现一个「同花顺数据」入口**；打开后在插件内用 API Key / Token 分段控件切换取数通道，API Key 页与 Token 页共用同一个插件入口。插件卡片显示 4/4 权限已授权、运行中。
- **插件页面**：API Key 通道在 macOS 正常渲染；点击「随机实例」会切换实例并执行，在未配置 API Key 的虚拟机内返回预期的「尚未配置 Fuyao API Key」提示，未发起外网取数。
- **本地产物**：`release/Workbench_0.2.0_with-plugins_0.1.0_macos-x64.app.zip`（SHA-256 `2eb5eb887ec4bf266407a16858f4f72dd582db26c1d251b56c75ebfcf5e97551`）与 `release/Workbench_0.2.0_with-plugins_0.1.0_macos-x64.dmg`（SHA-256 `553de97ffc80f4d4e309e9176589db0839b63fe7d8fee6fb201c8ae2a0ff73d0`）。

实机截图：[macOS VM 单入口侧栏](screenshots/macos-vm-single-entry.png)

> 本次只验证了 Intel x64 的 `with-plugins` 版本；Apple Silicon（aarch64）尚未在该 x86_64 虚拟机中运行验证，仍需 macOS runner 或 Apple Silicon 机器验证；虚拟机内未写入真实 API Key，因此真实外网取数仍需在配置凭据后补测。
