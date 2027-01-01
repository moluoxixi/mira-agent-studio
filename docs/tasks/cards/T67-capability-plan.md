# T67 · 为整项业务挑选能组合的能力

为补货需求找到字段与范围相容的整套资源，对冲突、缺失和禁止操作作出可核实的解释。

| 本轮状态 | 本地已实现 |
|---|---|
| 牵头 | 匹配与领域 |
| 直接前置 | `T59`、`T63`、`T64` |
| 关联验收 | [AI18](../05-ai-creation-and-data-access.md#ai18) |

**必读**　[工程规范](../../../AGENTS.md) · [交付规则](../README.md#rules) · [匹配顺序](../../设计/AI辅助创建与能力匹配.md#match) · [组合关系](../../设计/评审稿/能力目录与创作契约.md#binding) · [评测](../05-ai-creation-and-data-access.md#quality) · [接口与存储](../../设计/评审稿/能力目录与创作契约.md#commands)

## 代码落点与分工

[Java 匹配](../../../apps/api-java/src/main/java/io/mira/platform/matching/Matching.java) 与 [Hono 匹配](../../../apps/api-hono/src/modules/matching/service.ts)沿 T63 搜索并核对预算，按 [Java 组合规则](../../../apps/api-java/src/main/java/io/mira/platform/matching/CapabilityPlan.java)和[共享领域规则](../../../apps/api-hono/src/modules/matching/plan.ts)形成[方案](../../../packages/contracts/src/matching.ts)。[匹配面板](../../../apps/web/src/modules/workbench/agent/components/MatchingPanel/index.vue)展示建议与缺口，按原创建号读取[已存方案](../../../spec/control/domains/creation/003.sql)。

## 存储、接口与红线

`creation/match` 记录归一需求、禁令、用途、授权路径、每个必要字段的来源与规则版本。精确来源优先，融合多路排序后按结构、主键、粒度、单位、时效、翻页、费用和依赖约束求完整组合。`creation/plan` 按创建号和可选方案号回读。模型只比较获准编号。结果区分可采纳、待追问、部分覆盖和缺失。达到上限仍未查全须明示。

## 必测正反例

1. 为门店补货安排一组高分但缺商品键的来源和一组次高分可关联的来源。选出后者，列出两端必要字段、来源、页数与费用。若两个口径均可行且差异影响结果则先追问。
2. 不可用账面余额冒充可用量。循环依赖、无映射单位、越权、遗漏末页、必需下单、模型给出集合外编号、预算不足时均不交可执行组合。没有工具也能完成的任务给出空依赖方案。
3. 首句指定南岭，当前可见的只有其他门店库存。自动匹配先问范围，保留原创建号，已选工具、调用和费用均为零。用户在相关结果中主动指定版本后才比较，来源约束不符仍拒绝。短地名、确切命中和重读原方案都须复验。
4. 一项缺少可信证据，另一项有证据但少了保质期。即使缺证项排在第一，主因也应说明输出不全。仅选缺证项时仍提示缺证，调用与费用为零。

## 完成定义

**本地核对**　[组合样例](../../../tests/platform/db03-matching.test.mjs)验证首选来源粒度不符或两项无法关联时回溯，费用按页数估算。同一用例集覆盖首句范围、主动指定、同名来源的缺口与排除理由、指定来源冲突。[交回联验](../../../tests/platform-ui/db03-workbench.test.mjs)中，接收工具和技能后由作者按原条件重新匹配，已采纳版本不重复添加。见 `work/验收-T67-T69/验收记录.md`。

[双端组合](../../../tests/platform/db03-matching.test.mjs)、[发布](../../../tests/platform/db03-release.test.mjs)、[预算](../../../tests/platform/db03-budget.test.mjs)与[工作台](../../../apps/web/tests/integration/agents/db03-pages.integration.ts)断言每个输入的可用路径、失败原因、候选上限和未选差异。交最小反例与固定种子的确定性复跑。大样本另按 [T73 题库](../../../tests/platform/matching/corpus.mjs)核验。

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

**范围外与回退**　不在执行时重新匹配。推荐不可用时允许手选并执行同一复核，不得以“一键采纳”放宽要求。
