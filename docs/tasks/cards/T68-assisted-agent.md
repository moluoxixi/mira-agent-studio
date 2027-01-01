# T68 · 用业务描述起草和修订 Agent

用户从一句话得到可编辑草稿，多轮修改能保留人工决定和明确禁令。

| 本轮状态 | 本地已实现 |
|---|---|
| 牵头 | 助手工作台 |
| 直接前置 | `T67`、`T25` |
| 关联验收 | [AI19](../05-ai-creation-and-data-access.md#ai19) |

**必读**　[工程规范](../../../AGENTS.md) · [交付规则](../README.md#rules) · [业务样例](../../设计/AI辅助创建与能力匹配.md#case) · [原稿交互](../../设计/交互设计/02-Agent与Soul/README.md#04-用一句话创建助手) · [中断与恢复](../../设计/评审稿/能力目录与创作契约.md#states) · [接口与存储](../../设计/评审稿/能力目录与创作契约.md#commands)

## 代码落点与分工

在[原稿编辑器](../../../apps/web/src/modules/workbench/agent/components/DraftEditor/index.vue)接入[业务要求](../../../apps/web/src/modules/workbench/agent/components/BriefEditor/index.vue)、[创建建议](../../../apps/web/src/modules/workbench/agent/components/CreationPanel/index.vue)和[匹配方案](../../../apps/web/src/modules/workbench/agent/components/MatchingPanel/index.vue)。[Java](../../../apps/api-java/src/main/java/io/mira/platform/creation/CreationProposal.java) 与 [Hono](../../../apps/api-hono/src/modules/creation/proposal.ts)按[交付说明契约](../../../packages/contracts/src/agent-brief.ts)合并已选内容，沿用 [Java 草稿](../../../apps/api-java/src/main/java/io/mira/platform/release/Agents.java)和 [Hono 草稿](../../../apps/api-hono/src/modules/release/agents.ts)保存及复核。

## 存储、接口与红线

`creation/generate` 产出职责、Soul、资源、试题与缺口的分项建议。按用户选择调用与 `/api/action` 的 `agent.save` 相同的保存逻辑，保存原修订、禁令、版本和人工改动。模型、环境和接收人逐项核权。未明确的时间、范围与口径保留问题。草稿不产生调度和业务外发。

## 必测正反例

1. 输入补货需求，选择近 30 个完整营业日和两店，保留手写 Soul，拒绝下单，修改接收人后再生成。原稿逐项比较，重开能看到来源、剩余缺口、下一步及无工具任务的空选项。对照标题 100 与 101 字、正文 6000 与 6001、两个与三个协作者及角色引用与正文互斥。
2. 同一版本两窗冲突时保留本人未提交编辑。禁止以协作助手绕过禁令。调度不可用、模型不可用或输入不全时不可声称可每日执行。所有禁用控件由可聚焦外层提示原因和恢复条件。

## 完成定义

**本地核对**　[逐项采纳](../../../tests/platform/db03-release.test.mjs)验证修改读者后仅重写交付说明，保留手写角色和禁止下单，文本任务可不选工具。[页面复验](../../../apps/web/tests/integration/agents/db03-pages.integration.ts)核对重开恢复原费用与附加需求，失权或切稿后不采纳迟到结果。桌面、窄屏、键盘和请求记录见 `work/验收-T68/验收记录.md`。

在[草稿](../../../apps/web/src/modules/workbench/agent/studio.test.ts)、[工作台](../../../tests/platform-ui/db03-workbench.test.mjs)、[双端发布](../../../tests/platform/db03-release.test.mjs)走正常、冲突、空结果与只读。交桌面和窄屏的原参考与实现左右对照、键盘路径和请求记录。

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

**范围外与回退**　不加第二套编辑器或旧 HTTP 入口。停用助手建议后保留人工稿、版本和原发布门槛。
