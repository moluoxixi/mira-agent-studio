# T69 · 离开原稿补齐能力再带回确切版本

作者在原稿中补技能、转交接口需求并恢复，返回结果只更新仍匹配的缺口。

| 本轮状态 | 本地已实现 |
|---|---|
| 牵头 | 跨角色接力 |
| 直接前置 | `T65`、`T66`、`T68` |
| 关联验收 | [AI20](../05-ai-creation-and-data-access.md#ai20) |

**必读**　[工程规范](../../../AGENTS.md) · [交付规则](../README.md#rules) · [业务样例](../../设计/AI辅助创建与能力匹配.md#case) · [原稿交互](../../设计/交互设计/02-Agent与Soul/README.md#04-用一句话创建助手) · [中断与恢复](../../设计/评审稿/能力目录与创作契约.md#states) · [接口与存储](../../设计/评审稿/能力目录与创作契约.md#commands)

## 代码落点与分工

[原稿创建面板](../../../apps/web/src/modules/workbench/agent/components/CreationPanel/index.vue)、[技能页](../../../apps/web/src/modules/resources/skills/pages/platform/index.vue)和 [MCP 页](../../../apps/web/src/modules/resources/mcp/pages/platform/index.vue)共用[补齐面板](../../../apps/web/src/modules/workbench/agent/components/DependencyPanel/index.vue)。[Java](../../../apps/api-java/src/main/java/io/mira/platform/creation/CreationDependencies.java) 和 [Hono](../../../apps/api-hono/src/modules/creation/dependencies.ts) 按[子单契约](../../../packages/contracts/src/dependencies.ts)和[原稿关联记录](../../../spec/control/domains/creation/002.sql)核对发起、转交、回读与采纳。

## 存储、接口与红线

`creation/requestDependency` 按原创建号、缺口、需求修订与受托范围创建子单，`resume` 按原号回读后重验确切版本与原约束，先给差异再由作者采纳。子单仅含获准字段、合成样例及退回理由。阻止循环分派，父稿取消不删除合法发布的子资源。

## 必测正反例

1. 在同一草稿内由作者补齐 Skill，将缺少的门店工具交给维护者。关闭编辑器、丢失通知后重新打开，按原号找回两个结果。先后顺序互换仍各只采纳一次。
2. 维护者不可见私稿。改口径、删除缺口、撤回权限、旧版先回、重复回执或同号异文不得自动回填。无真实接口保持需求状态，不虚报就绪。

## 完成定义

**本地核对**　[工作台按原号恢复](../../../tests/platform-ui/db03-workbench.test.mjs)与[反序交回和撤权](../../../tests/authorization/workbench.test.mjs)覆盖技能先回和工具先回两种顺序，作者确认后只更新同一稿，接手人不能代为采纳。[页面切换复验](../../../apps/web/tests/integration/agents/dependencies.integration.ts)阻止旧方案的迟到响应和其他原稿的子单回填。

以[子单披露、取消与重匹配](../../../tests/platform/db03-enterprise-read.test.mjs)核对发起人、接手人和无关人员可见的字段，保留子单状态、取消和恢复证据。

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

**范围外与回退**　不以通知当权威记录，不默认授予接手人原稿编辑权。停用新分单后允许原号查明结果，失权时只显示获准提示。
