# QB 数据插件（workbench.qeubee）

面向固收场景的森浦 qeubee（QB）官方 MCP 取数插件。它在侧栏只占用一个 **「QB 数据」** 入口，与「同花顺数据」并列；不启用时不加载模块、不创建后台任务或进程。

## 功能

- **凭据保管**：Access Key（`X-Access-Key`）为必填输入，可选 OAuth Access Token（作为 `Authorization: Bearer`）；由 Rust 内核写入 `~/.workbench/secrets/qeubee.access_key` 与 `qeubee.access_token`，不回显到页面、不写入日志。
- **会话与授权清单**：保存凭据后自动建立 MCP 会话（`initialize` → `notifications/initialized` → `tools/list`），再调用 `listAvailableApis` 读取当前账号已授权的 API；清单为空时提示联系森浦客服/客户经理开通。
- **动态参数表单**：选中 API 后调用 `getApiDetail`，根据 `params` 中的 `paramName`、`paramType`、`isNullAble`、`defaultValue`、`paramSample` 等字段生成表单；支持必填校验、示例值、分组和返回字段定义查看。
- **查询与呈现**：`queryData(apiName, params)` 返回结构化 JSON 后，自动提取表格并保留原始 JSON；记录 API、行数、耗时到本地 `records/plugin/workbench.qeubee/runs`（仅摘要，不保存完整行情）。
- **随机实例**：授权清单加载后，宿主右上角「随机实例」会从当前已授权 API 中随机选择一个，按参数默认/示例值填入并实际查询；清单未加载时提供“刷新授权清单”的兜底实例。
- **筛选与刷新**：左侧清单可按 API 名称/说明筛选，可手动刷新授权清单；停用插件时停止上下文并取消未完成调用（通用运行时行为）。

## MCP 连接约定

- 端点：`https://data-api.qeubee.cn/sumscope/common/mcp/stream`（Streamable HTTP；内核只允许此固定端点，不接受任意 URL）。
- 认证：Access Key 请求头 `X-Access-Key`；可选 OAuth Access Token 请求头 `Authorization: Bearer ...`。未授权请求实测返回 HTTP 401 与 `missing X-Access-Key`。
- 协议：JSON-RPC 2.0 MCP，接受 `application/json` 与 `text/event-stream` 响应；内核维护 `Mcp-Session-Id`、`MCP-Protocol-Version`，会话失效时自动重建并重试一次。
- 工具命名：优先从 `tools/list` 中解析 `listAvailableApis`、`getApiDetail`、`queryData`（兼容带前缀/后缀的命名）；工具不存在时给出明确错误。
- 权限：插件清单只申请 `network`（受控外网）与 `storage`（本机查询摘要）两项，均为必需；没有导出、剪贴板或任务权限。

## 已知边界

- 插件按“账号已具备 qeubee MCP 权限”设计，实际 API 目录、参数结构和返回字段全部以 `listAvailableApis` / `getApiDetail` 的返回为准；仓库中的浏览器预览使用内置样例数据，不连接真实 qeubee。
- 实时货币经纪报价、成交与曲线是否通过 MCP 开放取决于账号权限；清单未出现时，插件不会凭猜测调用接口。
- 当前版本未实现浏览器 OAuth 授权码 + PKCE 自动登录；需要通过森浦/WorkBuddy 连接器取得 Access Key（或有效的 Bearer Token）后在插件内保存。后续如需要，可在内核增加 OAuth PKCE 回调服务并复用同一 MCP 会话层。
- 与所有网络插件一样，真实调用受森浦的账号配额、数据授权与使用条款约束；Workbench 只在本机保存查询摘要。

## 验证

- 浏览器预览端到端：`tests/e2e/qeubee.spec.ts` 覆盖单入口、权限确认、Access Key/Token 保存与清理、建立会话、授权清单、动态表单、必填校验、查询表格、原始 JSON、历史记录、筛选与随机实例。
- Rust 单元测试：覆盖 MCP SSE 响应解析、JSON-RPC 鉴权/会话错误映射。
- 真实 qeubee 取数未在仓库内自动测试（需要账号权限与真实凭据）。
