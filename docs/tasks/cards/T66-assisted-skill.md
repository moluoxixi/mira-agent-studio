# T66 · 查重并生成可比较的多文件 Skill

作者可采用已有技能、合法复制或生成多文件新稿，采纳失败时原树完整。

| 本轮状态 | 本地已实现 |
|---|---|
| 牵头 | 技能编辑 |
| 直接前置 | `T63`、`T64` |
| 关联验收 | [AI17](../05-ai-creation-and-data-access.md#ai17) |

**必读**　[工程规范](../../../AGENTS.md) · [交付规则](../README.md#rules) · [技能依赖](../../设计/技术设计/05-Skills/README.md#05-可复用的业务依赖) · [多文件采纳](../../设计/交互设计/03-Skills文件编辑/README.md#03-从业务做法起草或修改技能) · [业务口径](../../设计/AI辅助创建与能力匹配.md#skills) · [接口与存储](../../设计/评审稿/能力目录与创作契约.md#commands)

## 代码落点与分工

[技能编辑器](../../../apps/web/src/modules/resources/skills/pages/platform/index.vue)共用 T63 查重与 T64 创建进度，用[文件差异](../../../apps/web/src/modules/resources/skills/components/SkillProposal/index.vue)逐项确认。[Java](../../../apps/api-java/src/main/java/io/mira/platform/creation/SkillProposal.java) 与 [Hono](../../../apps/api-hono/src/modules/creation/skill.ts)核验基稿、变更路径与整包引用，再交各端技能保存。文件树与链接规则见[文件校验](../../../packages/skills/src/files.ts)和[引用校验](../../../packages/skills/src/links.ts)。

## 存储、接口与红线

按受控制度或需求生成主文件、参考材料、示例、业务要求与正反例的变更集合。以基稿摘要和路径逐项比较。`creation/accept` 按选择校验整包，复用 `skills/save` 的保存逻辑，禁止随建议执行发布。采用原版只挂引用，合法复制留来源，独立起草不借用受控正文。

## 必测正反例

1. 出现同义技能时分别走引用、合法复制与独立新建。作者保留自己改过的主文件，仅采用获准参考与例子，完整重开并核对未采纳内容与新包摘要。
2. 只有引用权时模型、预览和下载都拿不到文件。删除仍有引用的文件、路径折叠冲突、包超限、旧修订和采纳中断都要保全原树，不产生半个发布版。

## 完成定义

**本地核对**　[双端采纳](../../../tests/platform/db03-assets.test.mjs)验证断引用、路径冲突、包超限和保存中断均保全原树，原号重投只增加一个修订。[工作台](../../../apps/web/tests/integration/agents/db03-pages.integration.ts)只提交已选路径和基稿摘要。独立草稿保留人工主文件，采纳两项后重开摘要一致。引用和复制范围截图及整包摘要见 `work/验收-T63-T66/验收记录.md` 的 T66 样本。

用[编辑器](../../../apps/web/src/modules/resources/skills/platformFiles.test.ts)、[内容包](../../../apps/api-hono/src/modules/content/skill-package.test.ts)、[资产](../../../tests/platform/db03-assets.test.mjs)和[工作台采纳](../../../apps/web/tests/integration/agents/db03-pages.integration.ts)复验。提交三种权限下的差异截图、整包前后摘要及失败重开结果。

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

**范围外与回退**　禁止让 AI 自动启用、发布或给副本续权。关闭生成可继续用原编辑器，丢弃建议仅清理该批临时内容。
