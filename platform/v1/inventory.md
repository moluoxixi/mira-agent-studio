# 接入青禾库存

**企业模式**　[独立仓储联验](../../docs/授权部署与联验.md)使用 `/api/v2` 和独立网关。本人确认后由仓库审批、执行并返回正式回执。原有库存接法仅适用于以下历史模式。

**历史联调与后续验收。** 旧联调还依赖团队、任务、运行和指定审批人。按[独立网关的门户写入](../../docs/设计/MCP统一授权网关.md#write)验证无 Mira 任务的用户代办、企业审批、原单防重和独立查单。新验收另用[业务凭据适配包](../../docs/设计/OIDC与业务Token适配.md)核已有目标票、标准授权、查单权限、补同意与撤权。按[授权场景](../../task/02-mcp-gateway-and-reuse.md)对账，以下旧的换票记录不证明新能力已上线。

**v1 过渡协议记录 · 仅供版本追溯。** 本文的团队、邀请、应用角色及本地业务审批对应当时实现或旧方案，不是新装要求。现行目标见[企业接入](../../docs/设计/企业接入与管理菜单.md)、[接入契约](../../docs/设计/统一权限系统与接入契约.md)和[专项验收](../../task/01-identity-and-space.md)。 [目标办理流程](../../docs/设计/平台演进方案.md#business)要求企业审批并确认实际结果，旧审批路径只核退役和历史原单。

[原工作台](../README.md) · [知识产品接入](providers.md) · [工作台用例](../../apps/api/tests/integration/operations/operations.integration.ts) · [联调记录](../../task/01-identity-and-space.md)

库存查询、审批出库、回执查单使用独立仓储项目 `mira-inventory`。它单独启动、独立登录，持有库存与回执。工作台通过真实 MCP 服务调用，按业务操作号核对结果。仓管员也能通过仓储台账或 REST 独立核实。两套工作台使用同一个 Vue 构建，分别连接 Java 和 NestJS 企业服务。两套的登录、工具调用、审批和办结均运行在原 NestJS 工作台，未替代 v1 节点的执行中审批实现。

## 本机接入

1. 从工作台记录团队、经办人和复核人的内部编号。用独立库存仓库的 README 初始化本机配置、导入种子并启动。独立项目的 `npm run check` 需要 Node.js 24.12 或更高的 24 系列。每个仓库绑定一个团队和两名不同成员，密钥、账号均独立。先保持只读。
2. 在工作台进程的私有环境中设置下列参数并重启。将 `MIRA_BROKER_KEY` 单独从对应仓库的 `brokerKey` 注入。每个工作台实例使用本仓密钥。仅在本机合成账号验收时开放 `MIRA_BROKER_ALLOW_LOCAL`。不要把密钥写进前端、助手提示词、仓库或命令日志。
3. 管理员在「连接」登记敏感 MCP 连接「青禾库存」，目标 `qinghe-inventory`，地址与下表路由一致。添加至团队服务，刷新并核对下表三个工具，启用并要求审批。组装「仓储助手」，选择已有且可用的环境，允许上述工具，发布给团队。首次连接、工具发现和只读查询均无出库授权。
4. 在「业务权限与回执」按下表配置。仅授予仓储助手、经办人和指定复核人，确认期限和影响。本次使用 30 天授权期、单笔上限 20、每日上限 30 次。出库的回执查询工具选择 `receipt_lookup`。查询也按本次服务配置要求复核。
5. 将已发布的 Agent、服务、出库工具三项内部 ID 填入仓储配置对应仓库的 `binding.agent`、`binding.service`、`binding.cap`，重启仓储系统。变更服务、工具或成员后，重新核对两侧绑定和授权。初次核对用小额合成数据完成，下游业务状态以仓储回执为准。

```sh
export MIRA_BROKER_URL=http://127.0.0.1:53161/exchange
export MIRA_BROKER_ROUTES='{"qinghe-inventory":"http://127.0.0.1:53161/mcp"}'
export MIRA_BROKER_APPROVAL_TARGETS=qinghe-inventory
export MIRA_BROKER_ALLOW_LOCAL=1
```

| 工具与业务分类 | 允许的参数 | 允许返回的字段 |
| --- | --- | --- |
| `stock_lookup` 查询库存 · 查询 | `sku` | `warehouse,name,sku,bin,stock,unit,updated` |
| `stock_out` 申请出库 · 写入 | `sku,quantity` | `receipt,warehouse,sku,quantity,unit,stockBefore,stock,created,status` |
| `receipt_lookup` 核对出库回执 · 查询 | `operationId` | `receipt,warehouse,sku,quantity,unit,stockBefore,stock,created,outboundId,operationStatus` |

`MIRA_BROKER_APPROVAL_TARGETS` 默认关闭。仅将明确选择、地址固定、支持该协议的业务系统列入，逗号分隔。它不授予访问权限。已核准的显式个人写入才可能附加审批信息。发现、查询、数字员工、委托或自动步骤不获得这份写入凭据。详见[换票入口](../../apps/api/src/modules/connections/registry.ts)和[审批与结果核对](../../apps/api/src/modules/operations/operations.ts)。

## 核对一次完整业务

1. 经办人在「仓储助手」中选择「MCP 操作 → 青禾库存 → 查询库存」，填 `MILK-01`，加入本轮，填问题并送审。复核人在「任务中心 → 待我审批」核实后批准。记录当前余量 `N`。模型生成的回答和仓储返回的字段分别显示。
2. 同样选择「申请出库」，填 `MILK-01` 和数量 `1`。待批时没有扣减。复核人核对目标仓库、商品和数量后批准。成功显示 `OUT-…`、一箱和余量 `N-1`。另做一次审批驳回，仓库应无新单。若已批准但库存不足，仓库返回 `DEN-…`，前后库存相同。审批通过只能说明允许发起。
3. 选择「核对出库回执」。`operationId` 填原操作号或完整回执号。查询本身有新编号，`outboundId` 和 `operationStatus` 指向原单。查到拒单时查单成功，原单依旧拒绝。用独立[仓储台账](http://127.0.0.1:53161/)再次按号核对。换仓登录不能读取另一仓的单据。
4. 系统对账按原操作号查询，不能为原单产生新的出库请求。REST 可用 `GET /api/v1/receipts?operationId=…` 和 `GET /api/v1/receipts?receipt=…` 分别核对，用 `GET /api/v1/stock?sku=MILK-01` 查看当前余量。REST 需为 `/api/v1` 单独换票。台账、MCP 和 REST 会话互不通用。

## 授权、重启和回执

- [工作台](../../apps/api/src/modules/connections/registry.ts)在 `POST /exchange` 中发送目标、团队、经办人、资源和本次调用。仓储端签发仅供对应资源使用的 90 秒令牌。写入包含 `invocation.{agent,service,cap,job,run,operation}` 和 `invocation.approval.{reviewer,inputsSha256}`。摘要为按键名排序的实际参数键值对，用紧凑 JSON、UTF-8 和 SHA-256 小写十六进制表示。两箱茶对应 `[["quantity",2],["sku","TEA-03"]]`。本地审批凭据和明文参数不放入这段证明。仓储信任已鉴别的工作台执行了双人复核，参数摘要不能独立证明人的身份。
- 原操作号通过 `_meta["mira.local/operationId"]` 传给写入工具。REST 写入另要求 `Idempotency-Key` 等于正文操作号。仓库在同一事务中核对原单、扣库存、记回执。同仓同号同任务、经办人和参数只返回第一次的结果。旧号改量或改任务被拒绝。网络中断、沙箱更换或模型重启均不能成为换号重发的依据。
- 授权范围内的[原始回执](../../apps/web/src/modules/management/business/components/OperationResult/index.vue)归经办人查看。系统先核实操作、参数、任务、当前授权版本和记录，权限变化后旧结果隐藏。若只有已确认的业务流水，只显示获准的单号和状态，不能从申请参数推算库存。
- 出库已确认且仅生成回答中断时，经办人可在原对话核对后[按回执办结](../../apps/api/src/modules/jobs/update.ts)。只支持当前登录的本人、网页显式单项写入、已确认成功且没有其他待办、附件或暂停原因的任务。提交时核对任务修订和原操作号，只登记本地办结并留审计，不再次换票、调用工具或调用模型。未决、仅受理、拒绝、撤权、协作和多步骤任务均不适用。遇未知状态先向原系统查单。
- 本次使用本机回环 HTTP 与独立测试仓。上线前需另验企业身份、受信签发方和密钥轮换、传输保护、上游限额、凭据撤销、对账及故障恢复。没有采购、跨仓调拨或自动冲销权限。
