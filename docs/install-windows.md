# Windows 安装与首次启动

## 两种下载方式（v0.2.0 起）

| 下载方式 | 内容 | 本体版本 | 插件包版本 | 适用本体 | Windows 文件名 |
| --- | --- | --- | --- | --- | --- |
| 仅下载本体 | 工作台壳层 + 内核，无内置插件 | `0.2.2` | — | — | `Workbench_0.2.2_core-only_windows-x64-setup.exe` |
| 本体 + 插件包 | 本体 + 官方插件包（同花顺数据、QB 数据、中债登 · 上清所数据、底座实验室） | `0.2.2` | `0.3.0` | `>=0.2.0 <0.3.0` | `Workbench_0.2.2_with-plugins_0.3.0_windows-x64-setup.exe` |

- 本体版本与插件包版本独立；插件包只适用于其声明的本体范围。发布后可从对应 Release 的 `downloads.json` 核对当前最新版本与文件名。
- 安装包为 NSIS、当前用户安装，无需管理员权限。旧版 v0.1.0 单包（不含第一方业务插件）仍在 [GitHub Releases · v0.1.0](https://github.com/Bobby9527137/workbench/releases/tag/v0.1.0) / [GitCode Releases · v0.1.0](https://gitcode.com/Keen-neeK/workbench/releases/tag/v0.1.0) 保留。
- 仓库 `dist/installers/` 内是历史 v0.1.0 单包构建（例如 [Workbench_0.1.0_windows-x64-setup.exe](../dist/installers/Workbench_0.1.0_windows-x64-setup.exe)），不作为 v0.2.0 双发行版产物。

> 校验方法（可选，PowerShell）：`Get-FileHash .\Workbench_<版本>_<发行标识>_windows-x64-setup.exe -Algorithm SHA256`，与 `SHA256SUMS.txt` 对比。

## 安装步骤

1. 双击下载的安装包：`core-only` 为仅本体，`with-plugins` 为带官方插件包的版本。
2. 如果出现 Windows SmartScreen 提示“Windows 已保护你的电脑”，说明安装包尚未配置商业 Authenticode 签名。点击 **更多信息 → 仍要运行**。
3. 选择安装位置（默认安装到当前用户目录，无需管理员权限），按向导完成安装。
4. 安装完成后从开始菜单或桌面快捷方式双击 **Workbench** 启动。

系统要求：Windows 10 1809 及以上 / Windows 11（x64）；Microsoft Edge WebView2 Runtime（Windows 11 通常已内置，旧版 Windows 如缺失请先安装 Evergreen Runtime）。

## 首次启动会看到什么

- 无边框桌面窗口：顶部为自定义标题栏（左侧品牌、中间命令面板、右侧任务入口 / 主题切换 / 最小化 / 最大化 / 关闭）。
- 侧栏为工作区页面（概览、输入收件箱、本地数据）、工具插件（启用前为空）、运行（任务队列、操作日志）与平台（插件中心、设置）。
- 标题栏不再出现“BROWSER PREVIEW”标记；概览卡片会显示 `TAURI 2 · RUST KERNEL` 与 `LOCAL-FIRST`。
- 首次启动默认呈现**浅色冷灰**外观与浅灰底应用图标；外观可在「设置」切换浅色 / 深色 / 跟随系统。
- 插件中心：**仅本体**版显示「仅本体」，无内置插件；**本体 + 插件包**版显示插件包 v0.3.0（适用本体范围），预置「同花顺数据」「QB 数据」「中债登 · 上清所数据」与「底座实验室」，均默认**停用**，需点击「启用」并在权限对话框中确认授权。

## 数据存放位置

默认数据目录（Tauri `app_data_dir`）：

```text
%APPDATA%\dev.workbench.desktop\
├─ records\               # 长期数据：<命名空间>/<集合>/<记录>.json
├─ inbox\                 # 长期数据：每条输入一个 JSON 文件
├─ exports\               # 长期数据：Markdown / CSV / XLSX / JSON 等导出
├─ workbench.sqlite3      # 运行时库：仅设置、插件状态、任务与日志（schema v2）
├─ workbench.sqlite3-wal  # SQLite WAL（运行时）
└─ plugins\               # 预留给后续外部插件包安装
```

- 长期内容不存放在 SQLite；记录与输入均为可直接打开阅读的 JSON 文件，可直接备份或迁移。
- 若从 v1 测试库升级，首次启动会把旧 `records` / `inputs` 导出到 `records/`、`inbox/` 后删除旧表，再升级为 schema v2。

- 所有业务数据只保存在本机；没有账号、云同步或遥测上传。
- 可用环境变量 `WORKBENCH_DATA_DIR` 指定其它数据目录（便携 / 测试场景）。
- 卸载应用默认不会删除上述数据目录；如需彻底清理，请手动删除该目录。

## 验证安装包（开发 / 验收）

1. 启动后进入「设置」可看到应用版本 `0.2.2` 与本机数据目录。
2. 在「插件中心」启用「底座实验室」，运行「运行链路自检」：任务会首次失败、自动重试并完成（尝试 2/3）。
3. 在「任务队列」查看重试与结果 JSON；在「本地数据」看到 `plugin:workbench.lab / probes` 集合并可导出 XLSX。
4. 在「输入收件箱」打开“自动监听剪贴板”，复制一段新文本，数秒内应自动出现在收件箱。
5. 在「设置 → 检查更新」：未配置发布源时会明确显示“尚未配置发布源”。

## 常见问题

- **SmartScreen 拦截**：见上文“更多信息 → 仍要运行”；这是未做商业代码签名的预期行为。
- **启动后空白或 WebView2 错误**：确认已安装 WebView2 Runtime，并检查 `%APPDATA%\dev.workbench.desktop` 是否可写。
- **剪贴板监听没有捕获**：确认开关已打开；开启后第一次读取只建立基线，不会回填旧内容；只捕获文本，不捕获图片或文件列表。
- **任务停在“失败”**：应用重启或插件停用会释放 JS 执行上下文，遗留任务会被标记失败；回到来源插件重新发起即可。
