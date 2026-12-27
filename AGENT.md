# Workbench Agent Guide (v0.3)

你不需要先读源码。**先读运行时 manifest，再调用动作**。

## 1. 入口

Workbench 启动后会在本机回环地址开启 Agent Gateway，默认第一个可用端口为 `127.0.0.1:38473`。实际地址与令牌写在：

- `<data_dir>/agent/connect.json`
- `<data_dir>` 可在「设置」里看到，或由 `WORKBENCH_DATA_DIR` 覆盖。

```json
{
  "schema": "workbench.agent/v1",
  "url": "http://127.0.0.1:38473",
  "token": "<workbench-agent-token>",
  "manifest": "http://127.0.0.1:38473/agent/v1/manifest"
}
```

所有请求带 `Authorization: Bearer <workbench-agent-token>`，`GET /agent/v1/health` 除外。

```bash
BASE="http://127.0.0.1:38473"
TOKEN="<workbench-agent-token>"   # 从 connect.json 读取
curl -s -H "Authorization: Bearer $TOKEN" "$BASE/agent/v1/manifest"
```

第一步永远读取 `GET /agent/v1/manifest`。它返回契约版本、资源路径和 `read_first`；不要凭记忆猜接口。

## 2. 先读规则

`GET /agent/v1/constitution` 返回完整的 Agent Constitution（Markdown）。摘要：

1. 先发现，再行动；不存在的动作走 `extension.request`，不猜、不直接改文件。
2. 只通过 Action 操作；不直接改 SQLite、`records/`、`exports/`、密钥文件或插件源码。
3. 只为目标申请所需权限，启用插件不等于授权一切。
4. Token / API Key 只写不读；读取只返回 `configured` 布尔状态，不写日志、错误、响应。
5. 写操作优先读描述/计划，支持重试语义；不得把失败静默留给用户。
6. 删除、清空、卸载等后果操作必须由用户在 Workbench 界面确认；Agent 不能自行替代确认。
7. 删除插件默认保留数据；清理数据必须先归档并得到显式确认。
8. 优化只调声明过的参数（policy knob），先测基线，后验证，性能回退超过阈值就回滚。

## 3. 目录

| 资源 | 作用 |
| --- | --- |
| `GET /agent/v1/actions` | 全部动作 id、输入/输出 schema、效果、确认要求、错误码 |
| `GET /agent/v1/flows` | 动作之间的流程：接入、启用、运行命令、凭据、优化、扩展 |
| `GET /agent/v1/plugins` | 插件清单、启用状态、每条 `plugin_states.manifest` 的 commands |
| `GET /agent/v1/connections` | 内置数据提供方的凭据配置状态（已脱敏，只有布尔值） |
| `GET /agent/v1/openapi.json` | 本机 HTTP 接口的 OpenAPI 3.1 描述 |
| `POST /agent/v1/actions/{id}/invoke` | 调用动作，请求体 `{ "input": {...} }` |

## 4. 常用动作

```bash
# 查看插件及状态
curl -s -H "Authorization: Bearer $TOKEN" "$BASE/agent/v1/plugins"

# 启用插件（granted permissions 只传必要的）
curl -s -X POST -H "Authorization: Bearer $TOKEN" -H "Content-Type: application/json" \
  -d '{"input":{"plugin_id":"workbench.chinabond-shch","permissions":["network","export"]}}' \
  "$BASE/agent/v1/actions/plugin.enable/invoke"

# 调用已激活插件的命令（example）
curl -s -X POST -H "Authorization: Bearer $TOKEN" -H "Content-Type: application/json" \
  -d '{"input":{"plugin_id":"workbench.lab","command_id":"self-check"}}' \
  "$BASE/agent/v1/actions/plugin.run_command/invoke"

# 查看失败任务与日志（动作调用一律使用 POST）
curl -s -X POST -H "Authorization: Bearer $TOKEN" -H "Content-Type: application/json" \
  -d '{"input":{"limit":50}}' "$BASE/agent/v1/actions/tasks.list/invoke"
curl -s -X POST -H "Authorization: Bearer $TOKEN" -H "Content-Type: application/json" \
  -d '{"input":{"limit":50}}' "$BASE/agent/v1/actions/logs.query/invoke"
```

动作调用统一返回：

```json
{ "ok": true, "action_id": "plugins.list", "result": [] }
```

或结构化错误：`{ "error": { "code": "action_not_found", "message": "...", "retryable": false }, "status": 404 }`。

## 5. 使用自己的 Token / API

- 现有数据插件凭据通过它们在 Workbench 里的「设置 / 凭据」页面保存：同花顺的 Fuyao API Key 或 iFinD Token、QB 的 Access Key / OAuth Token、中债登与上清所为公开数据无需密钥。
- Agent 只能读 `connections.list` 得到 `configured: true|false`，**永远不要在当前版本尝试读取、记录或转述原始 Token**。
- 把凭据写入交由用户在界面完成；Agent 负责读取连接状态、启用所需插件、调用已授权的插件命令并验证输出。
- 新厂商 / 新 API 不在本版自动注册为通用连接；需要新的 provider 时，用 `extension.request` 记录 `summary`、`plugin_id`、`details`，等待实现并走新版本。

## 6. 扩展与优化

1. 先用 `plugins.list`、`tasks.list`、`logs.query` 定位是缺插件、缺权限、缺凭据、插件未激活还是命令不存在。
2. 缺少能力时调用 `extension.request`，写清期望输入/输出、目标流程与为什么现有动作不够；不要修改数据库或任意下载执行脚本。
3. 插件由开发者按 `docs/plugin-contract.md` 实现，新增命令/面板后必须通过 `npm run verify` 与 SDK 测试，再发布新版本。
4. 当前版本不提供外部插件热安装/进程隔离；请不要假设能通过 Gateway 上传并执行任意代码。
5. 优化只读诊断并调整已公开的配置；记录前/后测量和回滚路径，不靠猜测。

## 7. 安全边界

- Gateway 只绑定 `127.0.0.1`；端口冲突时依次尝试 `38473..38492`，以 `connect.json` 为准。
- `agent/token` 和 `connect.json` 存于本机数据目录；不要上传或打印。
- Gateway 不代理任意 URL；它只调用已登记的动作。网络请求仍由插件的 Rust 内核 provider 白名单执行。
- 当前 release 的 **确认、通用外部连接、外部插件热安装** 是后续里程碑，不会假装已经可用；manifest/动作描述会明确字段与错误。
