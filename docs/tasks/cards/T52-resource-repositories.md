# T52 · 迁移技能、发布、模型和知识仓储

同一作者从控权资源起稿、试跑到多版发布，迁移前后可见内容和使用上限相同。

| 本轮状态 | 本地已实现 |
|---|---|
| 牵头 | 资源与发布 |
| 直接前置 | `T50`、`T05`、`T22`、`T26` |
| 关联验收 | [AI03](../05-ai-creation-and-data-access.md#ai03) |

**必读**　[工程规范](../../../AGENTS.md) · [交付规则](../README.md#rules) · [对象化数据访问](../../../.agents/rules/data-access.md) · [迁移核对](../../设计/评审稿/双后端一致性与防漂移.md#object-rollout)

## 代码落点与分工

从[内容](../../../apps/api-java/src/main/java/io/mira/platform/content/Content.java)、[模型](../../../apps/api-java/src/main/java/io/mira/platform/model/ModelService.java)、[知识](../../../apps/api-java/src/main/java/io/mira/platform/knowledge/Knowledge.java)到[发布](../../../apps/api-java/src/main/java/io/mira/platform/release/Releases.java)逐组替换。Hono 对应 [content](../../../apps/api-hono/src/modules/content/)、[model](../../../apps/api-hono/src/modules/model/)、[knowledge](../../../apps/api-hono/src/modules/knowledge/)、[release](../../../apps/api-hono/src/modules/release/)。对照[资源工作台](../../../apps/web/src/modules/resources/catalog/pages/platform/)返回字段。

## 存储、接口与红线

覆盖 content 28、release 55、model 31、knowledge 28 个定义，包含 T50 已转项且只计一次。引用和正文查询分对象。以资源、版本、用途、主体和许可路径作条件，模型密钥与受控正文不得进入目录投影。

## 必测正反例

1. 同一技能以共享、受控引用、独立副本分别保存与撤回。比较两端字段、候选摘要、测试题修订、模型授权和知识访问结果。
2. 仅引用者不能读原件。比较跨空间版本时不得借另一侧权限泄露文件。发布中模型修订改变必须停止，旧候选无法直接再用。

## 完成定义

**本地核对**　原 142 项中 131 项等计划，10 项调整，1 项删除，另增 10 项。知识引用按访问号分页取关联任务。[清单](../evidence/db03/README.md#changes)将 T50 归入本批。草稿归档后不能重现旧修订，发布时核对保留题依据，恢复模型和知识任务时带租户条件。[知识库回执](../../../apps/web/tests/integration/knowledge/db03-search.integration.ts)覆盖来源、探测、翻页和文档授权。核对时不发起第二次上游调用。

对照[资源](../../../tests/platform/db03-assets.test.mjs)、[模型](../../../tests/platform/db03-model.test.mjs)、[知识](../../../tests/platform/db03-knowledge.test.mjs)、[候选](../../../tests/platform/db03-release.test.mjs)逐组输出 142 项处置与字段差异，证明被替换的字段、路由和语句不再被引用。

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

**范围外与回退**　不重写正式版、不把目录索引作为权威源。无法核实绑定上限时停止受影响写操作，保留原证据。
