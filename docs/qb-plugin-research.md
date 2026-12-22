# QB（qeubee）金融终端插件可行性调研

> 日期：2026-12-22　范围：只做调研，不实现插件。  
> 结论先行：**可以评估做插件，但可行性取决于你的 qeubee 账号是否开通官方数据 API / MCP 权限。** 首选路径是官方 qeubee MCP（OAuth / Access Key）；机构级 SMDS 数据服务是另一条正式路径；终端界面抓取或读本地缓存不作为推荐方案。

## 1. 名称与产品定位

- 固收圈常说的 **QB** 指 **qeubee**，厂商为 **森浦 Sumscope**（宁波森浦信息技术有限公司 / 上海森浦信息服务有限公司）。行业中常与 DM（寰擎信息）并称两类债券报价平台。
- 产品定位是面向机构交易员的人民币场外市场行情与固收信息终端，覆盖债券、资金、外汇、期货及衍生品等；核心能力集中在行情报价、经纪意向、成交、曲线与估值、资讯研究、计算工具与交易流程。
- qeubee 终端当前官方下载页列出的平台包括：Windows、macOS（Monterey 12.7.6 及以上）、Linux 信创、iOS、Android、HarmonyOS。旧 FAQ 仍写“仅 Windows”，以较新的下载页为准。

## 2. 与固收交易员相关的功能面

依据森浦官方产品页与公开产品资料，可归纳为：

| 模块 | 主要内容 | 对插件/自动化的意义 |
| --- | --- | --- |
| 资产行情 | 六家货币经纪商及各大交易所行情实时推送；标准化与衍生加工 | 核心价值最高（报价、经纪意向、成交），但数据授权最严格 |
| 分析工具 | 交易试算、曲线构建、信用评价指数与信用投研专题 | 适合做曲线/估值/试算类只读工具 |
| 市场资讯 | 7×24 财经快讯、交易时段追踪、专家分享/路演/课程 | 适合做事件与舆情摘要 |
| 数据服务（SMDS） | 多资产行情；多路整合与分发；**FIX 协议流式传输** | 机构级正式 API/推送/文件通道，通常按合同授权 |
| 交易解决方案 | 货币经纪商系统、债券承分销、固收交易系统 | 超出“只读数据插件”的范围 |
| 其他终端能力 | 报价面板、群消息与行情联动、内嵌净价/久期计算器、公告与研报检索、Excel 插件等 | 部分能力可作产品设计参考；Excel 插件不等同于开放给第三方的服务器 API |

公开的第三方产品介绍还提到：SMDS 行情数据服务以**接口调用、消息推送、文件交换**三种形态供给，内容包含实时报价、成交、快照、历史序列与参考数据，并配套字段字典、补数流程与主备链路。该页为第三方选型平台整理，细节需以森浦正式接口文档为准。

## 3. 可行的数据接入路径

### 路径 A（首选）：森浦官方 qeubee MCP

2026-09-18 财联社报道森浦升级债市交易投研体系时明确写到：森浦基于 **MCP 标准协议**连通腾讯 WorkBuddy，可对话式挖掘分析固收市场数据，已支持**债券基本信息、一级发行、舆情、宏观、交易日历、票据**等。这是官方公开确认的数据通道方向。

我又做了两项技术核对（2026-12-22）：

1. **公开 MCP 端点与社区归档的 WorkBuddy 连接器**
   - 社区归档的 `sumscope-data` 连接器配置指向：
     `https://data-api.qeubee.cn/sumscope/common/mcp/stream`（`streamableHttp`，30 秒超时）。
   - 归档的 Skill 描述了三个 MCP 工具：
     - `listAvailableApis`：列出当前用户**已授权**的 API（`apiName` + `apiDesc`）；
     - `getApiDetail`：取某个 API 的入参/出参定义（参数名、类型、必填、默认值、样例值、返回字段说明）；
     - `queryData`：按实际参数查询数据。
   - 推荐调用顺序是：**先取清单 → 再取参数定义 → 最后查询数据**；清单为空说明账号未开通相关数据接口。
   - 该仓库是第三方归档，不是森浦官网文档；但端点和调用方式与官方公开报道的方向一致，可作为技术摸底依据。

2. **端点鉴权实测（仅做未登录握手，没有查询任何业务数据）**
   - 向 MCP 端点发送标准 `initialize` 请求，返回 **HTTP 401**：
     - `WWW-Authenticate: Bearer resource_metadata="https://data-api.qeubee.cn/.well-known/oauth-protected-resource"`；
     - 响应体：`{"code":401,"data":[],"message":"missing X-Access-Key"}`。
   - 受保护资源元数据指向授权服务器 `https://auth.qeubee.cn`；授权服务器元数据声明支持：
     - `authorization_endpoint`、`token_endpoint`、`registration_endpoint`；
     - `authorization_code` + PKCE（S256）与 `refresh_token`；
     - `scopes_supported: read, write, offline_access`；
     - `token_endpoint_auth_methods_supported: none`（公共客户端）。
   - 这表明：**存在标准 OAuth 接入基础，但未授权请求拿不到数据；实际还需要有效的 `X-Access-Key` 或完成账号授权，且数据范围由账号的 API 授权决定。** OAuth 元数据里的动态客户端注册端点是否对你的机构账号开放，需要向森浦确认。

**结论（官方 MCP）**：技术上可做，且比直接啃 FIX 协议轻。对 Workbench 来说，未来的插件工作流可以完全借鉴 iFinD API Skill 的思路：

> 授权 → `listAvailableApis` 获取已开通接口 → `getApiDetail` 展示参数与返回字段 → `queryData` 发起取数，并把每个已授权 API 转成可运行的实例卡片。

主要不确定性：
- 你的 qeubee 账号当前是否包含 MCP / 数据 API 权限，以及具体能列出哪些 `apiName`；
- 第三方桌面客户端（Workbench）能否作为 OAuth 客户端接入，或是否必须走机构统一分配的 `X-Access-Key`；
- 公开报道中的 MCP 数据目录集中在基本面/一级发行/舆情/宏观/日历/票据，**实时货币经纪报价、成交明细、估值曲线是否通过 MCP 开放、是否需要额外采购，仍需确认**；
- MCP 的 Streamable HTTP / 可能的 SSE、会话头与现有 Workbench 内核网络层（仅 JSON 请求/响应、固定白名单端点、静态凭据）不同，需要扩展网络与 OAuth 支持。

### 路径 B：机构级 SMDS 数据服务

- 森浦官方产品页明确把数据服务（SMDS）列为独立业务：货币经纪公司多资产行情、多路整合与分发、**FIX 协议流式数据传输**。
- 适合机构统一采购、实时推送、历史批量与风控估值取数；对个人 Workbench 插件来说，接入与采购门槛更高，且需要合同和接口文档。
- 如果 Workbench 未来定位为部门级工具，并且机构已采购 SMDS，这条路能拿到最完整的实时数据；插件需要处理 FIX 会话/推送或批量文件，工作量明显大于同花顺插件。

### 路径 C：Excel 插件 / 手工导出（低门槛但能力有限）

- 森浦官方 LinkedIn 曾发布“qeubee Excel 插件宏观指标上线”（2023-04-13），说明终端生态已有 Excel 端取数/分析能力。
- 该能力不等同于开放 REST/MCP API；若没有 API 权限，Workbench 可考虑“手工导出/粘贴 → 解析”的轻量插件，但实时性、字段覆盖、批量能力和可维护性都弱，只能作为过渡或辅助。

### 路径 D：UI 抓取 / 读终端本地缓存（不建议）

- 报价群文本、本地缓存、界面按键自动化等方式并非官方契约，容易随版本更新失效，也涉及账号使用条款、数据再分发与留痕合规问题；不建议作为正式插件基础。
- 本次没有在本机发现已安装的 QB 终端，因此未做任何本地客户端分析或抓取。

## 4. 如果决定做插件：建议形态（尚未实现）

- 插件 ID 建议 `workbench.qeubee`，侧栏只保留**一个“QB 数据”入口**，打开后在插件内选择功能，不拆成多个侧栏项目。
- 连接方式优先用**官方 MCP**：
  - 新增内核 provider（如 `qeubee`）/ OAuth PKCE 登录或 Access Key 配置；凭据仅保存在 Rust 内核，不进入页面；
  - 支持 MCP `initialize` → `tools/list` → `tools/call`（若后续确认可用），或按已归档 Skill 的 `listAvailableApis` / `getApiDetail` / `queryData` 三个工具直接适配；
  - 只展示账号有权限的 API；清单为空时给出“联系 qeubee 客服/销售开通”的明确提示；
  - 每个已授权 API 可生成一个参数实例；随机实例按钮从当前可用 API 中抽取，沿用 Workbench 现有 `ctx.examples` 契约；
  - 首次取数前缓存 API 清单与参数定义，定期刷新，调用失败时刷新缓存并重试一次（沿用 Skill 的稳健做法）。
- 如果没有 MCP 权限但机构有 SMDS：先做批量文件/接口适配；FIX 实时流放第二阶段。
- 只有终端个人账号、没有任何 API 权限时：建议暂缓，不建议用抓取替代。

## 5. 上线前需要向森浦确认的问题

1. 我的 qeubee 账号是否开通 **MCP / 数据 API**？能否在 Workbench 这类本地第三方桌面程序中作为 OAuth 客户端接入？
2. `listAvailableApis` 实际会返回哪些 API（尤其：债券基本信息、一级发行、舆情、宏观、交易日历、票据；以及实时报价/成交/曲线估值是否包含）？
3. 认证方式具体是 `X-Access-Key`、OAuth Bearer 还是二者配合？是否支持动态客户端注册与本地回调地址？
4. 调用频次、数据量、并发与历史数据范围限制；数据是否可以保存在本机 JSON 记录中、用于生成内部简报？
5. 是否允许把取数结果导出为本地 Markdown/CSV，以及内部二次分发范围？

## 6. 结论与建议决策

| 方案 | 可行性 | 前置条件 | 建议 |
| --- | --- | --- | --- |
| 官方 qeubee MCP | **中高（有条件）** | 账号有 MCP/数据 API 权限；允许第三方 OAuth/Access Key；确认数据目录 | **首选，先向森浦确认权限后再立项** |
| 机构 SMDS 接口/推送/文件 | 中（重） | 机构采购合同、接口文档、FIX/批量接入 | 机构已采购时优先，个人插件不宜先做 |
| Excel / 手工导入 | 高（功能有限） | 可导出或粘贴数据 | 仅作过渡方案 |
| 终端 UI 抓取/本地缓存 | 低/不建议 | 稳定性、合规与条款均不明确 | 不纳入正式方案 |

**建议下一步**：先向 qeubee 客户经理/客服确认“个人或机构账号是否支持第三方本地桌面应用通过官方 MCP 取数，以及可用的 API 清单”。如果答复是可以，再按官方 MCP 做 QB 插件；如果只给终端界面账号，则当前阶段先不做实时数据插件，避免投入后卡在授权上。

## 7. 参考资料

- [森浦官方产品页（qeubee 终端、SMDS 数据服务、交易解决方案）](https://www.sumscope.com/app/products.html)
- [qeubee 官方下载页（支持平台）](https://www.sumscope.com/app/download.html)
- [qeubee 常见问题（机构实名认证、经纪报价开通等）](https://www.sumscope.com/app/question.html)
- [财联社：AI 在债市的创新应用：森浦重磅升级债市交易投研全流程管理体系（2026-09-18，MCP 支持范围）](https://www.cls.cn/detail/2487468)
- [第三方归档：Sumscope data MCP Skill 与连接器配置](https://github.com/infometa/workbuddyskills/tree/main/connectors/sumscope-data)
- [MCP 受保护资源 OAuth 元数据（实测可访问）](https://data-api.qeubee.cn/.well-known/oauth-protected-resource)
- [OAuth 授权服务器元数据（实测可访问）](https://data-api.qeubee.cn/.well-known/oauth-authorization-server)
- [人人都是产品经理：债券报价平台的幕后机制（2024-11-14，QB/DM 背景）](https://www.woshipm.com/pd/6140463.html)
- [森浦官方 LinkedIn：qeubee Excel 插件宏观指标上线（2023-04-13）](https://cn.linkedin.com/posts/sumscope_qeubee-excel-%E6%8F%92%E4%BB%B6%E6%93%8D%E4%BD%9C%E6%8C%87%E5%8D%97-activity-7052174563467546624-JCLL)
- [第三方选型页：SMDS 行情数据服务（仅作旁证，接口细节以森浦正式文档为准）](https://www.yun88.com/product/14592.html)
