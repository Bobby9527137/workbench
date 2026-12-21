# macOS 安装与首次启动

适用产物已在 [GitHub Releases · v0.1.0](https://github.com/Bobby9527137/workbench/releases/tag/v0.1.0) 与 [GitCode Releases · v0.1.0](https://gitcode.com/Keen-neeK/workbench/releases/tag/v0.1.0) 双源发布：

| 设备 | 下载文件 |
| --- | --- |
| Apple Silicon（M 系列） | `Workbench_0.1.0_macos-aarch64.dmg` 或 `Workbench_0.1.0_macos-aarch64.app.zip` |
| Intel Mac | `Workbench_0.1.0_macos-x64.dmg` 或 `Workbench_0.1.0_macos-x64.app.zip` |
| 校验 | `SHA256SUMS.txt` |

> 当前仓库的 Windows 环境无法本地构建 / 实机验证 macOS 包；v0.1.0 的 macOS 产物已通过 `.github/workflows/release.yml` 在 `macos-15`（arm64）与 `macos-15-intel`（x64）runner 上构建成功，并完成 ad-hoc 签名与 `codesign --verify --deep --strict`、打包 DMG / ZIP 并发布。下载后请按本文走查首次启动。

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

1. 在 GitHub 创建标签（如 `v0.1.0`）触发 Release 工作流；
2. 下载 `release-combined` 中的 `*_macos-aarch64.dmg`、`*_macos-x64.dmg` 与 `SHA256SUMS.txt`；
3. 在 Release Notes 中附上首次启动引导（或直接链接本文档）；
4. 后续如取得 Apple Developer ID，可在工作流中加入 `codesign --options runtime` 与 `notarytool` 公证，届时首次启动将不再出现 Gatekeeper 提示。
