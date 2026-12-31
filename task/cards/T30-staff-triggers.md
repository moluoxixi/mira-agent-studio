# T30 · 岗位计划、业务事件与限时委托

计划到期或企业事件到达时，同一事项只触发一次，并能说明它使用哪份岗位或个人授权。

| 交付范围 | Java · Web · G |
| --- | --- |
| 前置业务依赖 | `T14` |
| 准入条件 | 依赖未齐只做隔离样例 |

**必读**　[交付规则](../README.md#rules) · [13-数字员工](../../docs/设计/技术设计/13-数字员工/README.md) · [07-数字员工](../../docs/设计/交互设计/07-数字员工/README.md) · [MCP统一授权网关](../../docs/设计/MCP统一授权网关.md) · [10-对话与任务](../../docs/设计/技术设计/10-对话与任务/README.md) · [工程规范](../../AGENTS.md)

## 代码落点与分工

- [Java 计划](../../apps/api-java/src/main/java/io/mira/platform/staff/StaffPlans.java)与 [Hono 计划](../../apps/api-hono/src/modules/staff/plans.ts)按北京时间计算到期批次，按登记来源和事件号核对业务事件。[Java 库存派工](../../apps/api-java/src/main/java/io/mira/platform/staff/StaffInventory.java)和 [Hono 库存派工](../../apps/api-hono/src/modules/staff/inventory.ts)区分岗位与限时委托，发件前由[网关](../../services/gateway/src/internal.ts)复验。
- [计划与事件页](../../apps/web/src/modules/workbench/staff/components/PlatformPlans/index.vue)提交规则和已登记的派工号。用[岗位触发用例](../../tests/platform/db03-staff.test.mjs)与[表单测试](../../apps/web/src/modules/workbench/staff/plan.test.ts)核对跨修订防重、重启补核和到期停发。库存派工用本机服务联验，企业事件源另验。

## 存储、接口与约束

- `/api/v1/staff/assignments/bind` 绑定 `127` 的明确发布版和身份。`plans/save、toggle、triggerOnce` 写 `132 m_staff_trigger`，按受信时间窗或来源事件号在 `133 m_trigger_receipt` 防重。触发记录与任务受理原号关联。
- 独立岗位派工与个人限时委托择一，发件前重新核授权、委托截止、主管、版本、动作和预算。无人值守缺确认时保存释放，通知有权人。

## 必测正反例

关联验收　[BA52–53](../01-identity-and-space.md#ba52) · [MV11](../03-agent-versions-and-sharing.md#mv11) · [G03](../03-agent-versions-and-sharing.md#g03) · [DA11](../../docs/设计/评审稿/数据库验收场景.md#da11)

1. 创建者退出后，有效独立岗位继续工作。改为个人限时委托，截止时暂停，未发请求为零。
2. 跨版本生效边界、重复事件、触发后宕机重启只受理一次。错来源、试岗、岗位失权和无审批资格均不能启动。

## 完成定义

```sh
set -e
mvn -f apps/api-java/pom.xml test
npm run platform:verify
npm run authorization:verify
npm run typecheck -w @mira/web && npm run test:web && npm run build -w @mira/web
npm run test:architecture
```

**范围外与回退**　不继承创建人登录。停计划后禁止新触发，已发业务保持原号和原责任。
