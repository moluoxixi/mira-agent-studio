# 会话、提问、任务和结果

**v1 过渡协议记录 · 仅供版本追溯。** 本文的团队、邀请、应用角色及本地业务审批对应当时实现或旧方案，不是新装要求。现行目标见[企业接入](../../docs/设计/企业接入与管理菜单.md)、[接入契约](../../docs/设计/统一权限系统与接入契约.md)和[专项验收](../../task/enterprise-acceptance.md)。

[工作台](../README.md) · [Agent 与环境](environments.md) · [执行前审批](approvals.md) · [任务执行](runtime-jobs.md) · [数据操作](conversations.sql)

一个会话可以连续提问。每次提问生成一项新任务，首次尝试为 1。收到响应前断线，用同一提交号查询原任务。用户主动重试已符合条件的任务，才会增加该任务的尝试号。运行号在节点领取时生成，不能用作跨重试的业务编号。

在「资料查阅演练」问「费用」会生成会话 S、任务 J1。节点在实例 I1 执行，发布持久副本 1 并清理 I1。接着在原会话问「节假日呢」，得到任务 J2、轮次 2、尝试 1。新实例 I2 从副本 1 恢复原提问记录。两轮都有自己的任务与运行号，原会话号不变。外部业务是否成功仍需业务方的正式回执。

## 成员接口

使用成员凭据发起 `POST /api/v1/conversations/{操作}`。请求使用 UTF-8 JSON，标识和错误遵守[公共契约](README.md)。企业、团队、用户取自登录凭据。请求不能传入沙箱、Harness、执行环境、知识库选择或协作方覆盖参数。

| 操作 | 请求示例 | 响应 |
| --- | --- | --- |
| agents | `{}` | `items` 列出当前可用的最新发布版本，每项有 agentId、agentVersion、name、useKnowledge |
| submit 首问 | `{"agentId":"guide","agentVersion":1,"submissionId":"send-1","text":"费用","expectedKnowledgeRevision":1}` | 返回任务当前状态。每条协作路径、套件和环境版本在同一事务中冻结 |
| submit 追问 | `{"sessionId":"S","expectedRound":1,"submissionId":"send-2","text":"节假日呢","expectedKnowledgeRevision":1}` | 沿用原会话和发布版本。要求上一轮已结束，轮次匹配且原申请人仍有权。每会话最多 100 轮 |
| list | `{}` | `items` 按提交时间倒序返回本人最近 100 项，含任务状态、问题、Agent 标识与版本 |
| status | `{"jobId":"J1"}` | `{"jobId":"J1","sessionId":"S","round":1,"attempt":1,"state":"queued","revision":1}` |
| answer | `{"jobId":"J1"}` | 原提交者在任务成功后读取 `{text,items}`。复核执行、可用版本和引用现权。演练结果来自获准片段或明确的无命中提示 |
| check | `{"jobId":"J1"}` | 只复核同一结果能否继续显示，成功为 `{"visible":true}`。失败应清空已展示的结果和引用 |

问题须非空，最多 5,000 个 Unicode 码点。首次受理时按当前发布版本解析全套协作路径。协作方拥有独立配置，不继承调用方的环境。已发布新版本不影响原绑定，原环境失效时禁止改投。当前[本机节点](node.md)只处理无协作分支的任务。

## 重放、撤回和检索范围

- `submissionId` 按企业、团队与提交者隔离。同号同内容返回原任务的当前状态。不同问题、入口、轮次或显式知识修订复用同号，返回 `409 SUBMISSION_CONFLICT`。业务取消或重新审批按[命令协议](approvals.md)执行。
- `expectedKnowledgeRevision` 可选，工作台在已知修订时携带，取自 `/api/v1/knowledge/status`。知识任务的初次提交和追问在落库前核对该值。修订已变化返回 `409 RECONFIRM_REQUIRED`，不新增任务，不推进轮次。不依赖知识的任务忽略已通过类型校验的修订。
- 每项知识任务在加密申请中记录实际访问修订。审批、领取、外发和交付前重核当前授权。等待期间停用或修复连接，原请求不能发往变更后的接收方。原申请人仍可撤回未领取任务。核对检索路径后，可在原会话以新提交号提问。
- 已开始执行的任务必须核对原票和资源状态。查询结果不明时不重复外发，详情见[执行与结案](runtime-jobs.md)。

## 验收入口

[提交与追问](../../tests/platform/conversations.test.mjs) · [访问修订](../../tests/platform/knowledge-revisions.test.mjs) · [审批与重试](../../tests/platform/approvals.test.mjs) · [三种产品的检索及重建](../../tests/platform/runtime-knowledge.test.mjs) · [工作台审批与权限](../../tests/platform-ui/enterprise.test.mjs)
