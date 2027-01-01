# T72 · 处理目录异常并核对推荐反馈

维护者可核对积压、重复与失效项，定向修复后能证明旧权限未恢复。

| 本轮状态 | 本地已实现 |
|---|---|
| 牵头 | 目录维护与治理 |
| 直接前置 | `T67`、`T48` |
| 关联验收 | [AI23](../05-ai-creation-and-data-access.md#ai23) |

**必读**　[工程规范](../../../AGENTS.md) · [交付规则](../README.md#rules) · [目录责任](../../设计/AI辅助创建与能力匹配.md#directory) · [索引与撤权](../../设计/评审稿/能力目录与创作契约.md#sync) · [异常处理](../../设计/交互设计/10-资源广场与授权/README.md#05-找能力与维护异常) · [接口与存储](../../设计/评审稿/能力目录与创作契约.md#commands)

## 代码落点与分工

以[广场](../../../apps/web/src/modules/resources/catalog/pages/platform/)、[质量](../../../apps/web/src/modules/management/quality/)、[治理](../../../apps/web/src/modules/management/governance/)为入口。核对[Java 治理](../../../apps/api-java/src/main/java/io/mira/platform/governance/GovernanceQuality.java)、[Hono 治理](../../../apps/api-hono/src/modules/governance/quality.ts)与[事件回查](../../../apps/gateway/src/events.ts)的责任边界。

## 存储、接口与红线

`capabilities/terms`、`reviewDescription`、`repair` 分别核词表、摘要与运维权限。`creation/feedback` 按批次、建议项、主体与原号去重。展示缺描述、重复、冲突、积压、失效、未满足需求和费用。按版本审查采纳，重算只触及受影响投影。

## 必测正反例

1. 企业定义“可售”，两空间用同一别名表示不同口径。业务管理员保留差别并标记需追问。运维仅重建一处积压，核对连续水位、已清旧副本和重复反馈。
2. 无权者不能通过告警或汇总获知私有资源。修复中撤权不能恢复旧投影。点踩不得改企业词条，描述编辑不得改工具操作、审批策略或 Skill 必需字段。

## 完成定义

**本地核对**　[目录维护](../../../apps/web/src/modules/resources/catalog/components/CatalogMaintenance/index.vue)按权限分开词表、描述复核与修复，反馈按原建议去重。Java 与 Hono 的[七项对照](../../../tests/platform/db03-catalogops.test.mjs)覆盖同名异义、禁止自审、换人翻页和撤权重放。修正跨页丢失修复标志后，第 101 条损坏向量可续修，重试不重复计费。统计只纳入当前授权可核实的来源，反馈不会自动改写词表。按[原回执规则](../../../spec/control/db03.md#操作结果不明时查原回执)核对反馈和描述，网关精确复核不触发增量同步。失联复核时能力记录、事件和投递数保持不变。

[治理](../../../tests/platform/db03-governance.test.mjs)、[恢复](../../../tests/platform/db03-governance-recovery.test.mjs)、[工作台](../../../tests/platform-ui/db03-workbench.test.mjs)区分三类角色，交修复前后计数、拒绝样本、复核决定与经授权的清理结果。

```sh
set -e
npm run test:architecture
node tools/database/db03-manifest.mjs
mvn -f apps/api-java/pom.xml test
npm run typecheck -w @mira/api-hono && npm run test:hono && npm run build -w @mira/api-hono
npm run typecheck -w @mira/web && npm run test:web && npm run build -w @mira/web
npm run platform:verify
npm run authorization:verify
```

**范围外与回退**　不建独立于来源的授权台，不自动合并同名资源。撤销错误描述时另发修订并重算，不回退权限和真实工具版本。
