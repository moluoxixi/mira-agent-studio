# T62 · 自动建立双索引并修复乱序更新

存量与新版本自动进入关键词和向量索引，撤权立即生效，向量失败不阻断按确切版本接入。

| 本轮状态 | 本地已实现 |
|---|---|
| 牵头 | 检索与运维 |
| 直接前置 | `T60`、`T21`、`T31`、`T33` |
| 关联验收 | [AI13](../05-ai-creation-and-data-access.md#ai13) |

**必读**　[工程规范](../../../AGENTS.md) · [交付规则](../README.md#rules) · [目录责任](../../设计/AI辅助创建与能力匹配.md#directory) · [索引与撤权](../../设计/评审稿/能力目录与创作契约.md#sync) · [异常处理](../../设计/交互设计/10-资源广场与授权/README.md#05-找能力与维护异常) · [接口与存储](../../设计/评审稿/能力目录与创作契约.md#commands)

## 代码落点与分工

对接[网关变更](../../../apps/gateway/src/events.ts)、[Java 来源](../../../apps/api-java/src/main/java/io/mira/platform/access/Delivery.java)、[Hono 来源](../../../apps/api-hono/src/modules/access/delivery.ts)、[模型选择](../../../apps/api-java/src/main/java/io/mira/platform/model/ModelService.java)、[模型适配](../../../apps/api-hono/src/modules/model/models.ts)及双端计量、恢复任务。将索引置于可重建的数据边界内。

## 存储、接口与红线

存量按快照水位分批导入并追增量。获准的资源摘要与术语默认同时进入关键词和向量处理。按披露范围、内容、模型、维度、处理方和代次防重。变更事件按来源有序应用，缺序停该范围，拒绝水位先行。模型不可用保留待处理状态，费用按原号结算。

## 必测正反例

1. 在向量发布途中强制中断再恢复，确认重放同一事件不重复扣费。切换向量维度时新旧代并存，追平后切换。已核确切版本始终可直接取用。
2. 旧代插入晚于撤权、同号异文、来源不可确认、外发地域不符或额度耗尽。分别隔离、拒绝或留待处理，不复活旧授权，不私换模型，不混排向量。

## 完成定义

**本地核对**　[目录用例](../../../tests/platform/db03-catalog.test.mjs)核对缺序、补齐、拒绝水位、换维和中断重放。存量上架与部署[按页读取](../evidence/db03/README.md#catalog-page)，复扫返回相同结果，策略错配不得推进水位。[大库重开](../evidence/db03/README.md#catalog-reopen)保留完整外键检查，跨租户断引用阻止启动。[本地网关回读](../../../tests/platform/db03-matching.test.mjs)覆盖隔离后仍能按确切版本回读。授权范围内首条发布缺失或语义索引未就绪时返回 `partial`，不可见来源不改变覆盖结果，覆盖不足时阻止缺口补单。

对照[模型](../../../tests/platform/db03-model.test.mjs)、[预算](../../../tests/platform/db03-budget.test.mjs)、[恢复](../../../tests/platform/db03-governance-recovery.test.mjs)、[多副本](../../../tests/authorization/replicas.test.mjs)，提交对账清单、水位、清理回执、切换时延与未决费用。

```sh
set -e
npm run test:architecture
node tools/database/db03-manifest.mjs
mvn -f apps/api-java/pom.xml test
npm run typecheck -w @mira/api-hono && npm run test:hono && npm run build -w @mira/api-hono
npm run test:contracts && npm run test:skills && npm run test:contract
npm run platform:verify
npm run authorization:verify
```

**范围外与回退**　不把文档正文和参数实例当目录语料。仅在旧代仍可信时回切检索，否则保留确切回读与受控关键词，显示覆盖不足。
