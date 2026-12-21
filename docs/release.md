# 发布手册

## 1. 发布物

| 平台 | 产物 | 生成方式 |
| --- | --- | --- |
| Windows x64 | `Workbench_<version>_windows-x64-setup.exe` | 本地 `npm run desktop:build` 或 Release 工作流（NSIS，当前用户安装） |
| macOS Apple Silicon | `Workbench_<version>_macos-aarch64.dmg` + `.app.zip` | Release 工作流 `macos-15`，ad-hoc 签名 |
| macOS Intel | `Workbench_<version>_macos-x64.dmg` + `.app.zip` | Release 工作流 `macos-15-intel`，ad-hoc 签名 |
| 校验 | `SHA256SUMS.txt` | 发布工作流合并各平台校验文件 |

当前仓库内已有一份本地构建的 Windows 安装包：[dist/installers/Workbench_0.1.0_windows-x64-setup.exe](../dist/installers/Workbench_0.1.0_windows-x64-setup.exe)，校验见 [dist/installers/SHA256SUMS.txt](../dist/installers/SHA256SUMS.txt)。真实桌面端冒烟验收记录见 `artifacts/tauri-smoke.log`。

## 2. 发布前检查

1. 确认 `package.json`、`apps/desktop/package.json`、`apps/desktop/src-tauri/Cargo.toml`、`apps/desktop/src-tauri/tauri.conf.json`、`packages/sdk` 的版本号一致。
2. 更新 `packages/sdk/src/manifest.ts` 中的 `KERNEL_VERSION`（仅在契约变化时）并同步插件 `kernel` 范围。
3. 运行完整验证：

   ```bash
   npm run verify          # typecheck + 边界检查 + SDK 测试
   npm run test:rust       # Rust 内核单元测试
   npm run test:e2e        # 浏览器预览 E2E（需先启动 dev server，或让 Playwright 自动启动）
   npm run desktop:build   # 本地 Windows 安装包
   ```

4. 如更新了截图或文档，同步 `docs/screenshots/`。
5. 提交代码并打标签：`git tag v0.1.0 && git push origin v0.1.0`（只有维护者执行；当前工作区未做任何 git 提交）。

## 3. CI

`.github/workflows/ci.yml`：

- `web`（ubuntu-latest）：`npm ci` → 类型检查 → 边界检查 → SDK 测试 → 安装 Chromium 并运行 E2E → `build:web`。
- `rust`（windows-latest）：`npm ci` → `npm run test:rust`。

E2E 在本地默认使用已安装的 Chrome（`channel: chrome`）；CI 通过 `PLAYWRIGHT_CHANNEL=chromium` 使用 Playwright 自带内核。

## 4. Release 工作流

`.github/workflows/release.yml` 由 `v*` 标签触发：

1. **build-windows**：运行类型检查、SDK 与 Rust 测试 → 写入更新源 → `npm run tauri -- build --bundles nsis` → 复制并重命名安装包 → 上传 artifact `release-windows`。
2. **build-macos**（矩阵 `macos-15` / `macos-15-intel`）：
   - `npm run tauri -- build --bundles app`；
   - `codesign --force --deep --sign -` 做 ad-hoc 签名并 `codesign --verify --deep --strict`；
   - 用 `ditto` 打 `.app.zip`；用 `hdiutil` 生成含 `Applications` 快捷方式的 DMG；
   - 生成对应校验文件并上传 artifact。
3. **publish-github**：合并校验文件 → `softprops/action-gh-release@v2` 创建 GitHub Release 并上传全部产物 → 上传合并 artifact。
4. **mirror-gitcode**：若配置了 GitCode 凭据，则先检查 / 创建公开仓库，再把源码分支 / 标签镜像到 GitCode，并调用 `scripts/release/publish-gitcode.mjs` 创建 / 补齐 GitCode Release 与附件；未配置时明确打印跳过原因，不影响 GitHub Release。

### 4.1 GitHub 配置

| 类型 | 名称 | 说明 |
| --- | --- | --- |
| Variable | `GITCODE_REPO` | GitCode 仓库 `owner/repo`；配置后构建会同时写入 GitCode 更新源，当前为 `Keen-neeK/workbench` |
| Variable | `GITCODE_REPO_URL` | 可选；GitCode 仓库克隆地址，默认 `https://gitcode.com/<GITCODE_REPO>.git` |
| Variable | `GITCODE_API_BASE` | 可选；GitCode API 基址，默认 `https://api.gitcode.com/api/v5` |
| Secret | `GITCODE_TOKEN` | 对 GitCode 仓库有写权限的访问令牌 |

### 4.2 GitCode 说明与手动兜底

- API 依据 [GitCode OpenAPI v5 文档](https://docs.gitcode.com/docs/apis/) 实现并已实测：
  - 建库：个人命名空间用 `POST /api/v5/user/repos`（`private: false` / `public: 1`，已在 `Keen-neeK/workbench` 实测）；组织命名空间用 `POST /api/v5/orgs/:owner/repos`。
  - 创建 Release：`POST /api/v5/repos/:owner/:repo/releases`。
  - 上传附件：`GET /api/v5/repos/:owner/:repo/releases/:tag/upload_url?file_name=...` 取得地址和 headers，再 `PUT` 文件本体（脚本按此实现，不使用 multipart 上传）。
- **v0.1.0 已完成 GitCode 公开仓库与 Release 镜像**：仓库 <https://gitcode.com/Keen-neeK/workbench>，Release <https://gitcode.com/Keen-neeK/workbench/releases/tag/v0.1.0>，已上传 Windows 安装包、macOS arm64/x64 的 DMG 与 ZIP、`SHA256SUMS.txt`；GitHub 仓库的 `GITCODE_TOKEN` secret 与 `GITCODE_REPO=Keen-neeK/workbench` variable 已配置，后续标签发布由 `mirror-gitcode` 自动完成建库、源码镜像与附件上传。
- 源码镜像通道：GitHub Actions 使用 HTTPS `Authorization: Basic base64("oauth2:<token>")`（已在本地验证 `git ls-remote` 成功）；本地维护也可通过默认工作空间的 `.ssh-gitcode/id_ed25519`（`git@gitcode.com:Keen-neeK/workbench.git`）推送 `main` 与标签。
- 手动兜底命令（附件先放在 `release/`）：
  ```bash
  GITCODE_TOKEN=... GITCODE_REPO=Keen-neeK/workbench node scripts/release/ensure-gitcode-repo.mjs
  GITCODE_TOKEN=... GITCODE_REPO=Keen-neeK/workbench GITCODE_REF=v0.1.0 \
    GITCODE_RELEASE_DIR=release node scripts/release/publish-gitcode.mjs
  ```
- 若所用 GitCode 企业实例的接口路径或命名空间规则不同，脚本的错误信息会包含服务端响应；可在 GitCode 页面手动创建同名公开仓库与 Release 并上传 GitHub Release 的附件作为兜底。

## 5. 更新源配置

- 仓库默认 `apps/desktop/src-tauri/update-sources.json` 为空（`{"feeds":[]}`），所以源码运行与本地构建时「检查更新」返回“尚未配置发布源”。
- 发布工作流在构建前运行：

  ```bash
  node scripts/configure-update-feeds.mjs --github owner/repo --gitcode owner/repo
  ```

  生成：

  ```json
  {
    "feeds": [
      { "name": "GitHub Releases", "url": "https://api.github.com/repos/owner/repo/releases/latest" },
      { "name": "GitCode Releases", "url": "https://api.gitcode.com/api/v5/repos/owner/repo/releases/latest" }
    ]
  }
  ```

- 运行时也可用环境变量 `WORKBENCH_UPDATE_FEEDS` 覆盖（JSON，对象或数组形式）。
- 检查器会读取 `tag_name` / `version`、`html_url`、`assets[].name` 与 `browser_download_url`；如果某个源的返回结构不兼容，会把该源错误写入结果说明，其余源仍可工作。
- 当前版本只做只读提示，不下载或安装更新。自动更新需后续接入 Tauri Updater（签名公钥、更新包签名、`latest.json`）。

## 6. 本地构建 Windows 安装包

```powershell
# 仓库路径含中文时，脚本会自动把 CARGO_TARGET_DIR 指向系统临时目录的 ASCII 路径
npm run desktop:build
```

- 构建日志会给出安装包位置；若使用自定义 `CARGO_TARGET_DIR`，位置为 `<CARGO_TARGET_DIR>\release\bundle\nsis\Workbench_0.1.0_x64-setup.exe`。
- 本次构建使用的命令：`$env:CARGO_TARGET_DIR='C:\wb-target'; npm run desktop:build`，产物随后复制到 `dist/installers/`。
- 依赖：VS Build Tools（MSVC C++）、Rust stable、WebView2 Runtime、Node.js ≥ 22；Tauri CLI 会自动下载 NSIS 与插件工具。

## 7. 真实桌面端冒烟验收

Windows 构建完成后，可用以下方式在真实 Tauri 窗口内跑全链路冒烟（34 项检查，覆盖默认浅色冷灰主题、原生窗口最大化、JSON 长期文件、SQLite 仅保留运行时表、任务重试、真实导出文件、系统剪贴板监听、更新检查与日志）：

```powershell
# 1) 启动构建出的应用：隔离数据目录 + WebView2 远程调试端口
$env:WORKBENCH_DATA_DIR = 'C:\wb-smoke-data'
$env:WEBVIEW2_ADDITIONAL_BROWSER_ARGUMENTS = '--remote-debugging-port=9223'
$env:WEBVIEW2_USER_DATA_FOLDER = 'C:\wb-smoke-webview'
Start-Process 'C:\wb-target\release\workbench.exe'

# 2) 运行 CDP 冒烟脚本（Playwright connectOverCDP，不依赖浏览器预览 mock）
node scripts/smoke-tauri.mjs
```

本次验收结果：`34/34 项通过`，详见 `artifacts/tauri-smoke.log`。

### 已执行记录（v0.1.0）

- 公开仓库：<https://github.com/Bobby9527137/workbench>；标签 `v0.1.0` 对应的可构建提交已通过 GitHub Actions 完成发布。
- GitHub Release：<https://github.com/Bobby9527137/workbench/releases/tag/v0.1.0>，附件包含：
  - `Workbench_0.1.0_windows-x64-setup.exe`
  - `Workbench_0.1.0_macos-aarch64.dmg` / `.app.zip`
  - `Workbench_0.1.0_macos-x64.dmg` / `.app.zip`
  - `SHA256SUMS.txt`
- CI：`Web`（typecheck / 边界 / SDK / E2E / build）与 `Rust kernel` 均通过。
- 发布工作流三个构建 job 均成功；GitCode 镜像在初次自动运行时因凭据未配置而跳过，随后已用相同脚本完成补发：公开仓库 `Keen-neeK/workbench`、`main` 与 `v0.1.0` 标签、GitCode Release 及 6 个附件（4 个安装/应用包 + 校验文件 + 校验清单；另含平台自动生成的 4 个源码归档）。GitHub `/user` 返回 200，附件 SHA-256 与 GitHub Release 一致。
- GitHub Actions 已配置 `GITCODE_TOKEN` secret 与 `GITCODE_REPO` variable；HTTPS git 的 `oauth2:<token>` Basic 认证、SSH 部署密钥（`default-workspace/.ssh-gitcode/id_ed25519`）均已验证可用，后续标签发布将自动镜像。

## 8. 签名与后续

- **Windows**：当前安装包未做 Authenticode 签名；SmartScreen 可能提示。后续可配置代码签名证书并对 `workbench.exe` 与安装包签名，同时在工作流中设置 `TAURI_SIGNING_PRIVATE_KEY` 等更新签名变量。
- **macOS**：当前为 ad-hoc 签名；首次启动引导见 [install-macos.md](install-macos.md)。取得 Developer ID 后，将 `codesign --sign -` 替换为 Developer ID Application 身份，并加入 `xcrun notarytool submit` 与 `xcrun stapler staple`。
- **Updater**：启用 Tauri Updater 后，用同一 Release 上传 `latest.json` 与 `.sig`，并在 `tauri.conf.json` 中配置 `plugins.updater` 公钥。
