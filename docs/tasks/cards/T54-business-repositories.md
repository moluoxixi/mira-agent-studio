# T54 · 核对企业原单、岗位事项和结算

一笔业务经等待、恢复和迟到回执后只结算一次，换人不转移原付款义务。

| 本轮状态 | 本地已实现 |
|---|---|
| 牵头 | 业务与计量 |
| 直接前置 | `T50`、`T24`、`T30`、`T47` |
| 关联验收 | [AI05](../05-ai-creation-and-data-access.md#ai05) |

**必读**　[工程规范](../../../AGENTS.md) · [交付规则](../README.md#rules) · [对象化数据访问](../../../.agents/rules/data-access.md) · [迁移核对](../../设计/评审稿/双后端一致性与防漂移.md#object-rollout)

## 代码落点与分工

[Java 企业原单](../../../apps/api-java/src/main/java/io/mira/platform/enterprise/EnterpriseOrders.java)、[岗位](../../../apps/api-java/src/main/java/io/mira/platform/staff/Staff.java)、[预算](../../../apps/api-java/src/main/java/io/mira/platform/budget/Budget.java)与 Hono 的 [enterprise](../../../apps/api-hono/src/modules/enterprise/)、[staff](../../../apps/api-hono/src/modules/staff/)、[budget](../../../apps/api-hono/src/modules/budget/)按预留、出库、等待和结算分别核对。

## 存储、接口与红线

对应 enterprise 30、staff 60、budget 49。构造原业务号、操作用途、受益人与付款方、费率版本、金额单位和状态条件。受理前先核许可，发件在事务外，未知结果只查原单。严禁用并行实发对比两套写入。

## 必测正反例

1. 在各自独立种子上模拟待审批、丢回执、补投和迟到费用。检查一笔有效发件、一次实收、占用归零及原付款方不变。
2. 重复结算、数值越界、调岗后冒领与撤权后续办全部拒绝。审批结果未知不可自动释放额度。

## 完成定义

**本地核对**　原 139 项中 136 项等计划，调整费用预留和读取，删除未使用的 `budget.insert`，另增 4 项。见[账目定位](../evidence/db03/README.md#origin)。按[逐项清单](../evidence/db03/操作清单.csv)的业务号定位调用者。[发件取消](../../../tests/platform/db03-enterprise-cancel.test.mjs)与预算、调岗用例一并核验。

[预算](../../../tests/platform/db03-budget.test.mjs)、[企业](../../../tests/platform/db03-enterprise.test.mjs)、[岗位](../../../tests/platform/db03-staff.test.mjs)对照 139 项处置、原号及账本，包含并发冲突。

```sh
set -e
npm run test:architecture
node tools/database/db03-manifest.mjs
mvn -f apps/api-java/pom.xml test
npm run typecheck -w @mira/api-hono && npm run test:hono && npm run build -w @mira/api-hono
npm run platform:verify
npm run authorization:verify
```

**范围外与回退**　不更改计价或业务审批权。停止新发件，原单只读对账。不得恢复旧库覆盖新账。
