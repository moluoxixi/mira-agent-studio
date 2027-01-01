# T60 · 资源登记一次，按现权提供能力摘要

在原模块发布一次资源后，有权者能读到相应版本摘要，跨空间接收与发现权限保持分离。

| 本轮状态 | 本地已实现 |
|---|---|
| 牵头 | 目录与来源 |
| 直接前置 | `T57`、`T22` |
| 关联验收 | [AI11](../05-ai-creation-and-data-access.md#ai11) |

**必读**　[工程规范](../../../AGENTS.md) · [交付规则](../README.md#rules) · [目录责任](../../设计/AI辅助创建与能力匹配.md#directory) · [索引与撤权](../../设计/评审稿/能力目录与创作契约.md#sync) · [异常处理](../../设计/交互设计/10-资源广场与授权/README.md#05-找能力与维护异常) · [接口与存储](../../设计/评审稿/能力目录与创作契约.md#commands)

## 代码落点与分工

内容发布、分发接收、助手部署和知识变动时，同步记录[来源版本与事件](../../../spec/control/domains/capabilities/001.sql)。[网关](../../../apps/gateway/src/onboarding-events.ts)独立写入服务与工具事件。[Java](../../../apps/api-java/src/main/java/io/mira/platform/capabilities/Capabilities.java) 与 [Hono](../../../apps/api-hono/src/modules/capabilities/service.ts)沿[原始引用](../../../packages/contracts/src/capabilities.ts)复核现权，[资源广场和编辑器](../../../apps/web/src/modules/resources/catalog/components/CapabilityPreview/index.vue)共用摘要回读。

## 存储、接口与红线

以来源安装、租户、来源空间、资源种类、原标识、版本和披露范围标识一份记录。来源事务记录变化与可靠投递，G 独立写库。`capabilities/describe` 区分原定义、核准描述和现时操作。内容授权、分发接收、发现和可绑定分别举证。知识摘要不携文档，非公开代码不进入共享说明。

## 必测正反例

1. 分别发布工具服务、Skill、Agent、Soul 和知识能力，作者只登记一次。跨空间既有引用、获准副本和发现申请各得恰当视图。投影未到时持已核原号可回读确切服务版。
2. 两安装同标识不能串项。伪造来源、过期凭证、仅历史接收、跨路径拼列、私稿混入公共记录一律拒绝。核准用途描述不能改变实际路由与动作。

## 完成定义

**本地核对**　六类来源按确切版本与披露范围登记。[部署和网关回归](../../../tests/platform/db03-capabilities.test.mjs)核对撤回仅影响原路径、投影到达前可按原号回读、重复读取不推进水位。[契约](../../../packages/contracts/src/capabilities.test.ts)与[工作台](../../../apps/web/src/modules/resources/catalog/assets.test.ts)分别核对授权路径和披露字段，切换选择后丢弃迟到回执。

交每类来源的唯一键、负责角色、回读、撤回与删除证据。在[资产](../../../tests/platform/db03-assets.test.mjs)、[知识](../../../tests/platform/db03-knowledge.test.mjs)、[部署与网关](../../../tests/platform/db03-capabilities.test.mjs)和[跨空间引用](../../../tests/platform/db03-release.test.mjs)对照可见字段和原授权状态。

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

**范围外与回退**　不另建可写资源副本，不用接收代替许可。暂停向目录投递时保留来源事件与水位，恢复后按来源重放。
