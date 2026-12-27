# Agent Backend Contract v0.3

> 适用本体：v0.3.0 起。Agent 的入口是运行时，不是源码目录。

## 1. 目的

Workbench v0.3 在现有 Rust 内核与插件运行时之上增加 **本机 Agent Gateway**：

- 陌生 Agent 先读取 manifest 与 constitution，再按动作目录调用；
- UI 按钮与 Agent 共用插件运行时，不绕过权限、任务、日志与数据边界；
- 插件命令、任务、日志、凭据配置状态都可以通过本机 API 发现；
- 凭据只返回 `configured` 布尔状态，不返回原始 Token。

## 2. 发现与鉴权

启动后读取 `<data_dir>/agent/connect.json`，其中包含 `url`、`token`、`manifest`。Gateway 只监听 `127.0.0.1` 的回环地址；默认端口 `38473`，被占用时自动向后尝试到 `38492`。

| 请求 | 说明 |
| --- | --- |
| `GET /agent/v1/health` | 无需令牌，仅健康检查 |
| `GET /agent/v1/manifest` | 第一个要读的资源；含版本、read_first、资源路径 |
| `GET /agent/v1/constitution` | Agent 必须遵守的规则（Markdown） |
| `GET /agent/v1/actions` | 动作目录与 schema |
| `GET /agent/v1/flows` | 流程目录 |
| `GET /agent/v1/plugins` | 插件状态与 manifest（含 commands） |
| `GET /agent/v1/connections` | 凭据配置状态（脱敏） |
| `GET /agent/v1/openapi.json` | OpenAPI 3.1 |
| `POST /agent/v1/actions/{id}/invoke` | 调用动作；body 为 `{ "input": { ... } }` |

除 health 外，所有请求必须带 `Authorization: Bearer <workbench-agent-token>`。错误统一为：

```json
{ "error": { "code": "validation_error", "message": "...", "retryable": false }, "status": 400 }
```

## 3. 内置动作

| action id | 触发位置 | 功能 / 流程 | 副作用 |
| --- | --- | --- | --- |
| `system.status` | 后端 | 版本与契约摘要 | 只读 |
| `plugins.list` | 插件中心 |  plugin 状态、版本、manifest 与 commands | 只读 |
| `plugin.enable` | 插件中心「启用」/ 授权弹窗「启用并授权」 | 校验、授权、激活插件并发布贡献 | 写状态 / 授权 |
| `plugin.disable` | 插件中心「停用」 | 停用并取消该插件任务，保留数据 | 写状态 |
| `plugin.reload` | 插件中心「重新加载」 | 重新装载插件运行时 | 写状态 |
| `plugin.run_command` | 插件命令 | 调用已激活插件暴露的 command | 由插件定义 |
| `connections.list` | 设置 / 插件凭据页 | 只读返回字段级 `configured` 布尔值 | 只读 |
| `tasks.list` | 任务队列 | 读取任务状态、重试、错误 | 只读 |
| `logs.query` | 操作日志 | 读取最近脱敏日志 | 只读 |
| `extension.request` | Agent 扩展申请 | 把缺失能力写入 `data_dir/agent/requests/<id>.json` | 生成审计请求，不执行代码 |

### 3.1 插件命令如何被发现

`GET /agent/v1/plugins` 返回每个插件 `plugin_states` 中的 `manifest.contribates.commands`。Agent 先读 `plugins.list`，确认目标插件已启用，再调用：

```json
POST /agent/v1/actions/plugin.run_command/invoke
{
  "input": {
    "plugin_id": "workbench.lab",
    "command_id": "self-check"
  }
}
```

Gateway 将动作通过 Tauri 事件 `workbench://agent-invoke` 交给前端插件运行时（`pluginRuntime.runCommand`），执行结果或错误再经 `agent_response` 回传。**命令的参数传递目前只支持无参命令**；带表单输入的插件页面仍由 UI 承载。

## 4. 流程

| flow | 步骤 |
| --- | --- |
| `agent.bootstrap` | manifest → constitution → plugins → actions |
| `plugin.enable` | plugins.list → plugin.enable → plugins.list |
| `plugin.remove` | plugin.disable → 归档代码；仅显式确认才清理数据 |
| `plugin.run_command` | plugins.list → plugin.run_command → logs.query |
| `connection.use` | connections.list → 用户在 UI 写入凭据 → plugin.run_command |
| `agent.optimize` | tasks.list → logs.query → 只调公开参数 / extension.request |
| `extension.request` | 写入扩展请求 → 人工实现与测试 → 新版本发布 |

## 5. 安全与边界

- **不暴露密钥**：`connections.list` 不返回 key/token 值，Gateway 不写 provider 密钥到日志或 manifest。
- **不代理任意 URL**：Gateway 只能调用已登记动作；网络数据仍走现有 Rust `network.rs` 的 provider 白名单。
- **不执行任意代码**：`extension.request` 只落盘结构化请求，不安装包、不调用外部进程。
- **前端桥**：只有 `plugin.enable/disable/reload/run_command` 走前端运行时；Rust 侧完成其余只读与请求记录。

## 6. 与提案的差异（v0.3.0 实现边界）

本版本先交付 Agent 可发现、可控制、可审计的 **Gateway + 规则 + 动作/流程目录**。以下提案项仍在后续版本：

- 每个 UI 按钮都强制绑定 `action_id` 的全量改造与 CI 扫描；
- 通用 Connection Registry / 任意自定义 HTTP API / 模型 API 适配；
- 外部插件包的热安装、升级、回滚、worker 隔离；
- 破坏性动作的真实用户确认凭证系统。

当前用 `extension.request` 记录缺口；不会把未实现能力伪装成可用。
