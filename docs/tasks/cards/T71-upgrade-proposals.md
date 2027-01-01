# T71 · 给受影响的助手批量起升级稿

新资源到达后只给有维护权的人升级建议，批量起稿可逐项恢复，线上版本保持原样。

| 本轮状态 | 本地已实现 |
|---|---|
| 牵头 | 版本治理 |
| 直接前置 | `T70`、`T26`、`T48` |
| 关联验收 | [AI22](../05-ai-creation-and-data-access.md#ai22) |

**必读**　[工程规范](../../../AGENTS.md) · [交付规则](../README.md#rules) · [版本上限](../../设计/AI辅助创建与能力匹配.md#frozen) · [唯一绑定契约](../../设计/评审稿/能力目录与创作契约.md#binding) · [发布与试跑](../../设计/技术设计/04-Agent与Soul/README.md#并行修订试跑和发布) · [接口与存储](../../设计/评审稿/能力目录与创作契约.md#commands)

## 代码落点与分工

[发布版本列表](../../../apps/web/src/modules/workbench/agent/components/DraftList/index.vue)挂载[升级建议面板](../../../apps/web/src/modules/workbench/agent/components/UpgradePanel/index.vue)。[Java](../../../apps/api-java/src/main/java/io/mira/platform/upgrade/Upgrades.java) 和 [Hono](../../../apps/api-hono/src/modules/upgrade/service.ts) 依据[来源事件](../../../apps/gateway/src/onboarding-events.ts)和[反向依赖查询](../../../spec/control/domains/upgrade/queries.json)定位受影响的原版。两端分别用 [Java](../../../apps/api-java/src/main/java/io/mira/platform/upgrade/UpgradeProof.java) 和 [Hono](../../../apps/api-hono/src/modules/upgrade/proof.ts) 核验差异，按[同一契约](../../../packages/contracts/src/upgrades.ts)返回分项结果。

## 存储、接口与红线

按来源事件、受影响的 Agent 和原版、替换版本与维护范围记录建议和忽略理由。`creation/upgradeDrafts` 以明确选择的原版为基线，逐项生成可追溯新稿、冲突或待核。用 `history` 查批次。已完成批次逐项走 `result`，无须再发起稿命令。明确继续未完批次才走 `advance`。重核路由、风险、字段、禁令、授权和试跑。同一助手的多个原版可同批起稿。编辑冲突按原版核对，无来源版本的人工编辑影响该助手全部原版。源版本、默认投放及在途单均不可变。

## 必测正反例

1. 新库存工具发布后，维护者查看仍指向旧来源的 3 个助手，忽略一个，批量起两稿。中途断开，继续时已完成项取回原稿号，待办项按现权办理。
2. 版本倒序、同名重授、另一维护者先改、对其中一项撤权。无权项不暴露详情，冲突项不覆盖，同一事件不重复提醒。旧任务仍按旧绑定执行或受阻。

## 完成定义

**本地核对**　[三助手升级](../../../tests/platform/db03-release.test.mjs)中忽略一项、另起两稿，默认投放和试点未变，新稿仍需试跑。重开后按批次与序号查询，已办项仅复核当前资格，审计、草稿和结果行数不变。未办项返回 `409 DELIVERY_UNKNOWN`，不自动起稿。[客户端丢失回执](../../../tests/platform-ui/db03-workbench.test.mjs)后按原号找回已建稿。[撤权、并发编辑和关联工具退役](../../../tests/platform/db03-governance.test.mjs)仅拒绝受影响项或返回冲突，其余项仍可继续。

结合[网关原单与同名重授](../../../tests/authorization/agents.test.mjs)和[在途换版与恢复](../../../tests/platform/db03-independent.test.mjs)核对逐项响应、重放次数、旧版和新稿差异、默认投放与运行引用。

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

**范围外与回退**　不做运行时替换、自动重发或批量批准。关升级建议只停新通知和起稿，已建稿按原流程处理。
