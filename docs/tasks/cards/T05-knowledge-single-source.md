# T05 · 锁定租户知识源并按现权检索、阅读

同一租户只能绑定一个企业来源，员工能在获准范围检索和回读有依据的引用。

| 交付范围 | Java · Web |
| --- | --- |
| 前置业务依赖 | `T04`、`T36` |
| 准入条件 | 依赖未齐只做隔离样例 |

**必读**　[交付规则](../README.md#rules) · [08-知识库](../../设计/技术设计/08-知识库/README.md) · [05-知识库与文档](../../设计/交互设计/05-知识库与文档/README.md) · [企业接入数据库设计](../../设计/评审稿/企业接入数据库设计.md) · [分阶段实施清单](../../设计/评审稿/分阶段实施清单.md#profiles) · [工程规范](../../../AGENTS.md)

## 代码落点与分工

- Java 的 [Knowledge](../../../apps/api-java/src/main/java/io/mira/platform/knowledge/Knowledge.java) 锁定来源并复核引用，[KnowledgeCalls](../../../apps/api-java/src/main/java/io/mira/platform/knowledge/KnowledgeCalls.java) 处理计量和原号查回，[Products](../../../apps/api-java/src/main/java/io/mira/platform/knowledge/Products.java) 适配[供应商契约](../../../spec/control/providers.md)。Hono 对照[知识服务](../../../apps/api-hono/src/modules/knowledge/knowledge.ts)和[产品适配](../../../apps/api-hono/src/modules/knowledge/products.ts)。
- [企业知识库页](../../../apps/web/src/modules/resources/knowledge/pages/platform/index.vue)经[页面客户端](../../../apps/web/src/modules/resources/knowledge/pages/platform/client.ts)复用[企业契约校验](../../../apps/web/src/modules/resources/knowledge/enterprise.ts)。回归覆盖[绑定、分页、撤权和计费](../../../tests/platform/db03-knowledge.test.mjs)与[重开后按原号核对](../../../apps/web/tests/integration/knowledge/db03-search.integration.ts)。

三种产品在本地分别使用协议回环，真实数据集、企业授权和付费账单待现场核验。

## 存储、接口与约束

- `027–034/036/037` 覆盖包、验证、单源、文档和本地授权投影。首次启用锁定上游实例、命名空间和数据集，停用不释放身份。`035 m_document_copy` 仅在批准受管索引时启用。使用、引用和谱系由 `136–138` 留证。
- 沿用 `/api/v1/knowledge/` 的 `catalog/probe/bind/repair/disable/status/search/documents/chunks/citation`。工作台检索提交 `query` 和 `expectedRevision`。服务端生成受信范围交给适配器，返回前重核授权和连接修订。
- RAGFlow、Dify 按页核权，FastGPT 区分仅检索能力与不支持分页。无命中、撤权、上游失败分开反馈。
- 真实探测先核 `146`，分配实例另核 `147`、占用与清理，和 T21 共用试验结构。任何付费探测、检索或阅读均先过 [T31 首次计费检查](T31-budget-settlement.md#before-charge)，再按原调用号预留。

## 必测正反例

关联验收　[BA17–20](../01-identity-and-space.md#ba17) · [EA74–76](../01-identity-and-space.md#ea74) · [X05](../03-agent-versions-and-sharing.md#x05) · [DA02](../../设计/评审稿/数据库验收场景.md#da02)

1. 三产品分别在独立安装验证绑定、检索和引用。两个首次绑定并发只有一个成功，同源修复升修订。
2. 停用后换源、错数据集、上游越界返回、过期修订和切账号后迟到片段均拦截。未支持的页不能返回伪空页。
3. 计量链缺项或余额不足时付费请求零外发。响应丢失后重开只核原号，不重新发起检索。

## 完成定义

```sh
set -e
mvn -f apps/api-java/pom.xml test
npm run platform:verify
npm run typecheck -w @mira/web && npm run test:web && npm run build -w @mira/web
npm run test:architecture
```

**范围外与回退**　不新造第二套检索协议，修复只恢复同源连接，不重置历史绑定。
