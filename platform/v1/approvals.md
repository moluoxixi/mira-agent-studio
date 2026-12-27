# 首次执行审批与未领取重试

**v1 过渡协议记录 · 仅供版本追溯。** 本文的团队、邀请、应用角色及本地业务审批对应当时实现或旧方案，不是新装要求。现行目标见[企业接入](../../docs/设计/企业接入与管理菜单.md)、[接入契约](../../docs/设计/统一权限系统与接入契约.md)和[专项验收](../../task/01-identity-and-space.md)。 [目标办理流程](../../docs/设计/平台演进方案.md#business)要求企业审批并确认实际结果，旧审批路径只核退役和历史原单。

PF11A 覆盖平台入口创建的 Web 任务。Java 与 NestJS 共用 [审批语句](approvals.sql)、[会话语句](conversations.sql) 和 001、002 迁移。触及实例、租约、运行、业务步骤、等待或收尾记录的任务交由执行与恢复流程处理，此入口拒绝推进。批准成功的结果是 `queued`，不能据此认定已启动沙箱、完成任务或拿到外部业务回执。

## 部署策略

将 `MIRA_APPROVAL_POLICY` 指向部署者维护的本地 JSON 文件，限制为受信管理员可写并原子替换。以下样本要求团队 sales 的 A 由 operator 审批。

```json
{
  "version": 1,
  "rules": [
    {
      "tenant": "org",
      "team": "sales",
      "agentId": "A",
      "assignee": "operator",
      "ttlSeconds": 3600
    }
  ]
}
```

- 一个租户、团队、Agent 最多匹配一条规则，时限是正整数秒。文件缺损、格式错误、重复规则会拒绝受理并回滚。未设置路径或没有匹配规则时，新任务直接排队。曾经有送审要求的原任务在规则移除后不能通过重试绕开审批，可恢复有效规则后再试。
- 受理时核指定管理员的当前身份和团队资格。发起人不能批准自己。无法找到另一位符合配置的审批人时，修复部署策略后重新提交。请求字段不能指定审批人、时限、尝试号或批准依据。
- 初次送审与任务提交同事务，保留原申请人、原请求内容引用与摘要、Agent 版本、绑定摘要、授权修订、审批人、时限及申请编号。新一轮重新送审始终生成不同编号。
- 审批人读取待办或作新决定时重核提交者路径和当前授权。原策略或审批人资格失效，待审记录标记为 `invalid`。过期标记为 `expired`。两者都只关闭尚未领取的本次尝试，任务为 `error`。过期检查由待办查询和决定请求触发，本批没有后台定时清扫或自动转交。
- 任务创建、重试后的新尝试和审批各自有版本。返回的 `revision` 始终取任务修订号。批准只让已存在的当前尝试排队，不能再加一次。未领取的终止尝试保留原有结案证明、事件、结果快照和通知记录。
- [隔离节点领取](runtime-jobs.md) 与后续执行边界还会只读核验原批准及回执。批准后撤权、规则移除、资格修订不符或审批到期时，已排队尝试保持未领取。若提交者仍具备权限，可取消后重试，触发当前策略重新送审。已领取的尝试只准按原票清理，不借用未领取的重试入口。

## HTTP

使用平台 Bearer 身份，所有操作使用 `POST /api/v1/approvals/{操作}`。不接收额外字段。命令号由客户端生成，限 1–96 个英文字母、数字、下划线或短横线。响应丢失时重发原命令，另作决定需重新核对新修订并换号。

| 操作 | 请求对象字段 | 条件和返回 |
| --- | --- | --- |
| pending | 空对象 | 管理员只收到分配给本人且仍可见的 `items`。每项含 approvalRequestId、jobId、requester、agentId、agentVersion、text、attempt、revision、expiresAt。expiresAt 为毫秒时间戳 |
| decide | jobId、approvalRequestId、expectedRevision、commandId、decision | 仅原指定管理员。decision 为 approve 或 reject。批准进入 queued，驳回关闭为 rejected |
| cancel | jobId、expectedRevision、commandId | 原提交者可取消未领取的 approval 或 queued 任务，状态为 cancelled。排队前已决定的记录不重写 |
| retry | jobId、expectedRevision、commandId | 原提交者只能重试最新一轮且具备未领取结案证据的 rejected、cancelled、error 任务。原尝试号加一，按当前规则决定是否重新送审 |

三个写操作成功均返回 `{jobId,attempt,revision,state}`。同一租户、团队、主体和命令号只追加一次决定。同号同义重放在复核当前主体、授权修订、原申请与回执可读性后返回原最小回执。进入后续轮次或停用执行套件仍可读回，不重新申请、执行或修改状态。原主体或审批资格失效后拒绝读回，不返回申请正文。当前状态另查 `POST /api/v1/conversations/status`。

同号异义返回 `409 SUBMISSION_CONFLICT`，新命令指向旧申请、过期、修订不符或不再符合未领取条件返回 `409 RECONFIRM_REQUIRED`。身份、权限和可见性沿用平台的 401、403、404。授权依据、配置或持久化能力不可用时拒绝操作。

依赖知识库的申请在提交时记录访问修订。审批或重试时遇到修订变化，不得让旧问题转给新的接收方。原提交人仍可撤回尚未领取的申请，前提是成员授权、当前轮次、任务修订与未执行证据仍成立。已领取的任务须进入[原票回收流程](runtime-jobs.md)。

## 验证范围

以上是旧版未领取审批规则。现行 DB03 通过[发布复核](../../tests/platform/db03-release.test.mjs)、[角色隔离](../../tests/authorization/approvals.test.mjs)和[企业原单](../../tests/platform/db03-enterprise-session.test.mjs)分别核验权限与重放。
