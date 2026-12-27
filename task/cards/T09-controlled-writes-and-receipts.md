# T09 · 门户独立出库、企业审批和原单找回

关闭 Mira 后，门户仍能代表获授权员工办理一次出库，在首次响应丢失时找回原单。

| 交付范围 | G · 门户 · 仓储 |
| --- | --- |
| 前置业务依赖 | `T08` |
| 准入条件 | 依赖未齐只做隔离样例 |

**必读**　[交付规则](../README.md#rules) · [MCP统一授权网关](../../docs/设计/MCP统一授权网关.md) · [企业接入数据库设计](../../docs/设计/评审稿/企业接入数据库设计.md#external) · [OIDC与业务Token适配](../../docs/设计/OIDC与业务Token适配.md) · [14-审批与回执](../../docs/设计/技术设计/14-审批与回执/README.md) · [工程规范](../../AGENTS.md)

## 代码落点与分工

- [门户](../../services/portal/src/main.ts)在确认时保存业务键和摘要，[客户端](../../services/portal/src/client.ts)按键定位后凭原号读回执。[网关账本](../../services/gateway/src/journal.ts)约束唯一原单，[发件处理](../../services/gateway/src/dispatch.ts)核逐笔证明，[关闭事务](../../services/gateway/src/first-cleanup.ts)登记待清理轮次。[首用材料管理](../../services/gateway/src/first-use.ts)负责领取和提交后的删除核实。[仓储夹具](../../tests/authorization/stack.mjs)启动独立库存项目 `mira-inventory`，分开核对审批和扣库。
- 回归核对[独立门户重开](../../tests/authorization/portal.test.mjs)、[首发丢响应与受限找回](../../tests/authorization/recovery.test.mjs)、[跨应用及跨副本竞争](../../tests/authorization/replicas.test.mjs)和[补授权回调清理](../../tests/authorization/interaction.test.mjs)。

本地使用示例仓储和合成业务发生，企业认可的发生依据、审批系统及真实库存另验。

## 存储、接口与约束

- `submit_outbound` 要求可信确认方独立展示并绑定实际交易、原应用、稳定主体与截止。默认 `writeReuse=false`，写票逐笔独占。另批复用须核[权威首用时刻、固定截止和逐笔交易证明](../../docs/设计/OIDC与业务Token适配.md#grant-scope)。
- 首发前按[企业认可的业务发生](../../docs/设计/MCP统一授权网关.md#occurrence)争唯一 `160` 原号，再关联 `084/161` 发件、`162` 观测和 `204` 待发事件。每条外部来源在网关租户内按 `(stable_client_id, business_subject_id, business_key)` 唯一，与内部来源键互斥。授权轮换不换原号，同键异文 `409`。跨 UTC 日未发先重核额度。
- 门户提交前持久保存业务键和规范摘要。`get_outbound` 按号查询或携 `lookupBy=businessKey, businessKey, businessHash` 找回，后者只给 `operationId/status/revision`。独立核对原应用、主体、接收方与当前查单权。企业审批、仓储执行和可披露范围各自判断。
- 补授权回调只更新授权，须由原方显式继续。意图过期、取消、撤权或终态先到时先落不可再领再幂等清理。发件结果未知仅用原号查，查单和撤单分别授权。

## 必测正反例

关联验收　[MC33–44](../02-mcp-gateway-and-reuse.md#mc33) · [AC39](../02-mcp-gateway-and-reuse.md#ac39) · [AC109–112](../02-mcp-gateway-and-reuse.md#ac109) · [AC120](../02-mcp-gateway-and-reuse.md#ac120) · [AC135](../02-mcp-gateway-and-reuse.md#ac135) · [G05–06](../03-agent-versions-and-sharing.md#g05) · [DA07](../../docs/设计/评审稿/数据库验收场景.md#da07)

1. Mira 停机时门户提交 → 审批通过库存仍 Q → 仓储执行后 Q−1。丢首次响应并重开 G，按原业务键找回，核 G 写发件、W 受理、实际扣库各 1 次。
2. 两个客户端以不同键争同一发生，按 [MC42](../02-mcp-gateway-and-reuse.md#mc42) 核首发唯一。跨人、跨应用找回、异文、应用自身写及借写专用票查单均拒。并发回调、I5 冻结、跨副本重复领取及终态先到均不多发。
3. 关闭写复用时跨实例重包同一票不能二次消费。另批复用时两笔独立发生各验新证明，旧证明重放、到期、权威起点不明均拒。未批准时只验关闭和拒绝。

## 完成定义

```sh
set -e
npm run authorization:check
npm run authorization:verify
npm run test:architecture
```

**范围外与回退**　不依赖 Mira 任务、内部员工审批或本地沙箱。冻结新写后留原号和未决占用，禁换键重发。
