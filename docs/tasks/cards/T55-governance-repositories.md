# T55 · 迁移核验、材料与网页并验证恢复

跨期恢复不复活已撤授权，材料确认和网页稿在各自安装条件下可重开。

| 本轮状态 | 本地已实现 |
|---|---|
| 牵头 | 治理与恢复 |
| 直接前置 | `T50`、`T33`、`T47` |
| 关联验收 | [AI06](../05-ai-creation-and-data-access.md#ai06) |

**必读**　[工程规范](../../../AGENTS.md) · [交付规则](../README.md#rules) · [对象化数据访问](../../../.agents/rules/data-access.md) · [迁移核对](../../设计/评审稿/双后端一致性与防漂移.md#object-rollout)

## 代码落点与分工

[治理恢复](../../../apps/api-java/src/main/java/io/mira/platform/governance/GovernanceRecovery.java)与 [Hono 恢复](../../../apps/api-hono/src/modules/governance/recovery.ts)先行。[Java 创作](../../../apps/api-java/src/main/java/io/mira/platform/authoring/Authoring.java)和 [Hono 创作](../../../apps/api-hono/src/modules/authoring/public.ts)分别迁移准备单、站点、编辑，逐域核验安装条件。

## 存储、接口与红线

覆盖 governance 92、intake 10、sites 13、siteedit 5。用恢复上下文、保留期限、材料清单摘要、原件版本、草稿修订与访问上限决定受影响记录。未选能力只做不建不读的反例。

## 必测正反例

1. 在独立临时安装复验保全与清理、分批材料确认及旧版另存。比对恢复前后可见性、保留期限和原始确认号。
2. 仅入册未提取的材料不得算可用。访客不能查受控正文。旧快照不能复活被撤销的访问。未选能力不得出现业务表。

## 完成定义

**本地核对**　原 120 项中 114 项等计划，3 项调整，3 项删除，另增 3 项。恢复与材料文件明确投影，告警核对[原单和授权](../evidence/db03/README.md#origin)，关联到多项任务时不猜归属。见[查询差异](../evidence/db03/README.md#changes)。在[独立安装](../../../tests/platform/db03-independent.test.mjs)按恢复库的实际路径重开，复核撤权、任务状态和同安装身份。[材料上传](../../../apps/web/tests/integration/authoring/db03-intake.integration.ts)区分本地准备失败和提交后失联。[网页与库存](../../../tests/platform/db03-sites.test.mjs)查单不新增网页、模型或库存调用，明确失败与在途分别处理。

按[恢复](../../../tests/platform/db03-governance-recovery.test.mjs)、[准备单](../../../tests/platform/db03-intake.test.mjs)、[网页](../../../tests/platform/db03-sites.test.mjs)交 120 项处置。选配功能分别引用 T28、T16、T34 的已核条件。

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

**范围外与回退**　不替用户开启可选能力或匿名分享。恢复不一致先隔离旧库，核清当前见证和授权后再开放读取。
