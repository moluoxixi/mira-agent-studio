# T58 · 按已核操作后果决定确认与审核

任意名称的新写工具遵守原有确认、审批、查单和字段限制，改名不降低审核要求。

| 本轮状态 | 本地已实现 |
|---|---|
| 牵头 | 网关与业务审批 |
| 直接前置 | `T57`、`T09`、`T23`、`T24` |
| 关联验收 | [AI09](../05-ai-creation-and-data-access.md#ai09) |

**必读**　[工程规范](../../../AGENTS.md) · [交付规则](../README.md#rules) · [创建即接入](../../设计/AI辅助创建与能力匹配.md#mcp) · [工具使用依据](../../设计/评审稿/能力目录与创作契约.md#binding) · [网关](../../设计/技术设计/07-MCP网关/README.md) · [接口与存储](../../设计/评审稿/能力目录与创作契约.md#commands)

## 代码落点与分工

[动作策略](../../../packages/contracts/src/tool-policy.ts)和 [Java 策略](../../../apps/api-java/src/main/java/io/mira/platform/tools/ToolPolicy.java)按已核操作确定确认与复核要求。[订单复核页](../../../apps/web/src/modules/management/gateway/components/OrderReview/index.vue)展示原单内容。[Java 原单](../../../apps/api-java/src/main/java/io/mira/platform/enterprise/EnterpriseOrders.java)和 [Hono 原单](../../../apps/api-hono/src/modules/enterprise/orders.ts)衔接本人确认与续办。G 在[订单审核](../../../apps/gateway/src/onboarding-orders.ts)和[调度](../../../apps/gateway/src/dispatch.ts)时复核最终参数、审批记录和调用资格。

## 存储、接口与红线

工具版本固定业务动作、读写后果、参数和字段上限、意图、审批、双审、幂等及查单策略。调用与批准时取各方约束中更严格者。审批绑定最终对象、有效期、工具修订和内容摘要。Mira 审核不能替代企业审批。风险未知、无原号核对能力的写入不能发布。

## 必测正反例

1. 给一个中性名称的出库操作配置双审，在两次不同人审核、业务许可和本人确认完备后发给本机替身。重复回执仅计一次。核准的只读工具按自身策略读取。
2. 将该工具改为查询式别名并标注只读也不能降级。审批后改数量、作用域或路由须重新核验。审批人重复、授权收窄、查单结果未决时不得另发写请求。

## 完成定义

**本地核对**　[中性名称与双审](../../../tests/authorization/approvals.test.mjs)中，“查看库存”按 `stock.submit` 办理。改标只读、本人自审、同人重复审批或改数量、范围和路由均受阻。[正常与未决回执](../../../tests/authorization/dispatch.test.mjs)均按原号找回，企业侧各收到一次请求、建立一张申请。

对照[动作与审批矩阵](../../../packages/contracts/src/agent-studio.test.ts)和[双端企业原单](../../../tests/platform/db03-enterprise.test.mjs)，核对工作台、发布审核与网关各自的拒绝时点、原单、出站次数和最终字段。

```sh
set -e
npm run test:architecture
node tools/database/db03-manifest.mjs
mvn -f apps/api-java/pom.xml test
npm run typecheck -w @mira/api-hono && npm run test:hono && npm run build -w @mira/api-hono
npm run test:contracts && npm run test:skills && npm run test:contract
npm run typecheck -w @mira/web && npm run test:web && npm run build -w @mira/web
npm run platform:verify
npm run authorization:verify
```

**范围外与回退**　不重写历史审批或放宽旧六项。关闭新写入后仅保留受控查单和核账，未决状态不得当成失败重发。
