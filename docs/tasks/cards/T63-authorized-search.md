# T63 · 在编辑器和资源搜索中找得到可用项

相同需求在不同身份下只返回各自可以发现的内容，并区分直接选用、申请与待核。

| 本轮状态 | 本地已实现 |
|---|---|
| 牵头 | 资源搜索 |
| 直接前置 | `T61`、`T62`、`T03` |
| 关联验收 | [AI14](../05-ai-creation-and-data-access.md#ai14) |

**必读**　[工程规范](../../../AGENTS.md) · [交付规则](../README.md#rules) · [目录责任](../../设计/AI辅助创建与能力匹配.md#directory) · [索引与撤权](../../设计/评审稿/能力目录与创作契约.md#sync) · [异常处理](../../设计/交互设计/10-资源广场与授权/README.md#05-找能力与维护异常) · [接口与存储](../../设计/评审稿/能力目录与创作契约.md#commands)

## 代码落点与分工

[资源广场](../../../apps/web/src/modules/resources/catalog/pages/platform/index.vue)、[草稿资源](../../../apps/web/src/modules/workbench/agent/components/DraftResources/index.vue)、[技能](../../../apps/web/src/modules/resources/skills/pages/platform/index.vue)和 [MCP 接入](../../../apps/web/src/modules/resources/mcp/pages/platform/index.vue)共用[搜索组件](../../../apps/web/src/modules/resources/catalog/components/CapabilitySearch/index.vue)与[客户端](../../../apps/web/src/modules/resources/catalog/client.ts)。[Java](../../../apps/api-java/src/main/java/io/mira/platform/catalog/Catalog.java) 与 [Hono](../../../apps/api-hono/src/modules/catalog/catalog.ts)按[检索契约](../../../packages/contracts/src/capabilities.ts)核对本地来源与网关现权后排序。

## 存储、接口与红线

`capabilities/search` 与 `describe` 在可披露范围内对精确标识、术语、关键词和语义候选合并排序，按绑定路径保留上限。计数、提议、缓存、精排、提示与翻页全程同权。明示可选用、可申请、待核和部分覆盖，未授权资源不留下名称或数量。

## 必测正反例

1. 作者能搜到“门店现货”的获准别名并比较两种库存口径。仅发现权者看到允许披露的申请入口。取六个同名资源，每页两项，重开前后均按可见编号排序。关键词可用但向量失败时正确提示。
2. 换租户、用途、空间、权限或索引代次后拒用旧游标。仅有一条受限记录的对照库不能改变无权用户看到的建议、计数、分类、日志和模型输入。
3. 在[网关查证中批准描述](../../../tests/platform/db03-matching-evaluation.test.mjs)，分别让工具进入和退出候选集。标题、候选与向量要与更新后的独立查询一致。连续引入未经查证的工具时须返回版本冲突，无权者仍看不到工具和数量。
4. [Hono 网关断开](../../../apps/api-hono/src/modules/enterprise/gateway.test.ts)时，在原时限内仅对确认只读且尚未收到响应的连接重置重读一次。核查首次同步、写命令、超时、HTTP 失败和响应体中断均未重放。

## 完成定义

**本地核对**　[双端检索](../../../tests/platform/db03-catalog.test.mjs)验证六项同分跨页和重开后的次序，高分无权项不改变可见结果，换空间或索引代次拒绝旧游标。[本地检索](../../../apps/api-hono/src/modules/catalog/search.ts)使用分词和向量评分，未向外部模型发送候选。[工作台](../../../apps/web/src/modules/resources/catalog/search.test.ts)复核接收单和绑定权，详情撤权即清屏。空结果、部分覆盖和按原号重试见 `work/验收-T63-T66/验收记录.md` 的 T63 回环样本。

用[检索契约测试](../../../packages/contracts/src/capabilities.test.ts)、[资产授权](../../../tests/platform/db03-assets.test.mjs)和[网关现权](../../../tests/platform/db03-capabilities.test.mjs)核对可见结果。附检索前、模型前与交付前的授权断言、空结果、翻页与重试截图。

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

**范围外与回退**　不做运行时发现。停用语义精排时显示实际覆盖，已失效引用不能因离线而继续使用。
