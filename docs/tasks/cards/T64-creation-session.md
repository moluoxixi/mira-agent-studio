# T64 · 可恢复地生成建议并逐项采纳

模型调用中断、重复提交和多人编辑时，用户能按原号恢复建议且不会丢失手改内容或重复结算。

| 本轮状态 | 本地已实现 |
|---|---|
| 牵头 | 辅助创作与计量 |
| 直接前置 | `T50`、`T21`、`T31` |
| 关联验收 | [AI15](../05-ai-creation-and-data-access.md#ai15) |

**必读**　[工程规范](../../../AGENTS.md) · [交付规则](../README.md#rules) · [创作命令](../../设计/评审稿/能力目录与创作契约.md#commands) · [计量](../../设计/技术设计/18-用量与预算/README.md) · [模型管理](../../设计/技术设计/09-模型与连接/README.md#模型管理与后端选型)

## 代码落点与分工

助手、技能和 MCP 入口共用[创建面板](../../../apps/web/src/modules/workbench/agent/components/CreationPanel/index.vue)、[客户端](../../../apps/web/src/modules/workbench/agent/client.ts)和[进度契约](../../../packages/contracts/src/creation.ts)。[Java](../../../apps/api-java/src/main/java/io/mira/platform/creation/Creation.java) 与 [Hono](../../../apps/api-hono/src/modules/creation/creation.ts)按[创建记录](../../../spec/control/domains/creation/001.sql)组织修订、计费和采纳，复用现有模型连接、预算预留和目标领域保存。

## 存储、接口与红线

`creation/start`、`read`、`revise`、`cancel`、`generate`、`accept` 按发起人、原空间、创建号、基稿修订和建议批次记录状态。`generate` 分 `prepare` 核价和 `send` 确认发送，只采纳确认差异。保存和处理回执同事务。外部调用独立防重，按处理方、实际传出字段、原付款方和用途预核，发出后未知转待核。

MCP [批次迁移](../../../spec/control/domains/creation/004.sql)沿用原列。生成批次用带 `mcp:` 前缀的目标与禁令摘要作为 `draft_id`，在同一发起人和空间内查未决调用。采纳只记录选择，[接入表单](../../../apps/web/src/modules/resources/mcp/components/OnboardingPanel/index.vue)保留人工修改，沿用 `onboarding/verifyTools` 和 `onboarding/publishService`。

## 必测正反例

1. 起一份无工具助手稿，先接受职责、再拒绝其余建议。离开重开后手工修改，重生成只给出差异。重复采纳返回同稿同修订，已有人工决定不被覆盖。
2. 取消后结果晚到、同号异文、切换身份、旧修订回写、两窗并采、额度耗尽和计费响应丢失。禁止注入原稿、越权回读、重复计费或未核就释放预留。
3. [MCP 回填](../../../apps/web/tests/integration/mcp/onboarding.integration.ts)仅带入方法、相对路径和字段名。来源失配、目标缺少接口依据或手动表单在等待期间变化时保留原表单。采纳后仍须核验，再明确发布。

## 完成定义

**本地核对**　[创建面板](../../../apps/web/tests/integration/agents/db03-pages.integration.ts)在发送前展示处理方、出站字段和费用，确认后才发送，重开按原创建号核对。[采纳回归](../../../tests/platform/db03-creation.test.mjs)验证旧批次不能覆盖手改，[预算回归](../../../tests/platform/db03-budget.test.mjs)验证未发取消释放预留，已发取消只结算一次，丢回执后重启仍不重复发出。

[创建](../../../tests/platform/db03-creation.test.mjs)、[模型](../../../tests/platform/db03-model.test.mjs)、[预算](../../../tests/platform/db03-budget.test.mjs)及[工作台](../../../tests/platform-ui/db03-workbench.test.mjs)核对创建号与模型原号的对应，断言草稿版本、实耗与未决账。区分手动可编辑、模型不可用和需人工核对。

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

**范围外与回退**　不增第二套模型连接、身份或账本。关停新生成后保留手工保存、原稿和未决调用核账，不用新号重试未知结果。
