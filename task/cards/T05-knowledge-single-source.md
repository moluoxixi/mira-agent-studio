# T05 · 知识库租户单源锁定、适配包检索与文档分页阅读

> **用法**：直接交给 AI 编码代理执行。严禁本地 `git push`。

| 字段 | 内容 |
| --- | --- |
| 编号 / 阶段 | `T05` · 第二批（`T01`、`T04` 完成后启动） |
| 目标端 | `platform/v1/` · `apps/api-java` (`knowledge/`) · `apps/web` (`resources/knowledge`) |
| 前置业务依赖 | `T01`, `T04`（系统连接 `024`） |
| 共用文件写锁 | `apps/api-java/src/main/java/io/mira/platform/Knowledge*.java`、`apps/web/src/modules/resources/knowledge/` |

## 1. 一句话成品目标

在 `apps/api-java` 与 `apps/web` 完成**每租户唯一知识源锁定（首次启用后禁止换源）**、**RAGFlow / Dify / FastGPT 三种适配包**检索与分页浏览文档、空间范围授权投影（`030/037`）与引用溯源（`136`），消除前后端两套搜索契约混用风险。

## 2. 必读权威文档与工程规范

- 知识库技术与交互：[docs/设计/技术设计/08-知识库/README.md](../../docs/设计/技术设计/08-知识库/README.md) · [docs/设计/交互设计/05-知识库与文档/README.md](../../docs/设计/交互设计/05-知识库与文档/README.md)
- 适配协议与契约：[platform/v1/providers.md](../../platform/v1/providers.md) · [platform/v1/README.md](../../platform/v1/README.md)
- 目录规范提醒（双契约隔离）：[.agents/rules/directories.md](../../.agents/rules/directories.md)（特别注意 `enterprise.ts` 与 `client.ts` 搜索字段不可混用）

## 3. 精确代码落点与边界红线

- **Java 控制面**（`apps/api-java/src/main/java/io/mira/platform/`）：
  - `Knowledge.java`、`KnowledgeStore.java`
  - `knowledge/Provider.java`、`Products.java`、`Ragflow.java`、`Dify.java`、`FastGpt.java`、`DocumentPage.java`、`Hit.java`、`KnowledgeApi.java`
- **前端**：`apps/web/src/modules/resources/knowledge/`（`index.vue`、`enterprise.ts`、`components/EnterpriseLibrary/`、`LibraryConnection/`、`DocumentReader/`、`LibraryAudience/`）
- **红线**：
  1. **租户单源锁定**：`m_kb_binding(029)` 每个租户至多一条历史生效来源；首次启用后锁定，**严禁**通过停用、断连、卸载或直接调接口换源/更换数据集；同源连接修复须核对上游实例/命名空间/数据集一致性并推进访问修订；
  2. **权限不放大**：`m_knowledge_grant(037)` 只能是 `m_kb_scope(030)` 与来源授权的本地有效范围投影，每次检索必须把 `scope_ref` 传给上游适配包并留存过滤证据；
  3. **FastGPT 边界**：RAGFlow 与 Dify 支持文档分页浏览与片段回读，FastGPT 仅支持检索与引用（调用文档分页明确返回不支持而非伪造空页）；
  4. **契约不混用**：企业知识库路径（`enterprise.ts`）严格传入 `query` 与 `expectedRevision`，不得混入旧 `SearchRequest` 字段。

## 4. 数据库与 HTTP 契约

- 表职责：`m_kb_package(027)`、`m_kb_verification(028)`、`m_kb_binding(029)`（租户唯一源约束）、`m_kb_scope(030)`、`m_kb_access(031)`、`m_knowledge_grant(037)`、`m_knowledge_use(136)`（引用溯源）；条件表 `m_index_copy(035)` 默认不启用
- 接口（`/api/v1/knowledge/:operation`）：
  - `verifySource` / `bindSource`（并发首次绑定保证租户内最多一次成功）/ `repairConnection`（验证同源并升修订，旧引用许可失效）
  - `search`（带 `query`、`expectedRevision`、空间与主体范围，实时核权与撤权水位，区分无命中与服务失败）
  - `listDocuments` / `readDocumentPage`（按页核文档与授权，拒绝越界页、异源或已撤权文档）
  - `readCitation`（回读已交付引用时重新按现权校验）

## 5. 前端界面与交互细节

- 首次接入页：先验证连接与数据集，确认成员整库读取权与外发范围后再启用；启用后彻底隐藏并禁用换源入口；
- 搜索与阅读页：切空间/账号立即用 `useLatest` 抛弃旧结果；检索途中撤权或访问修订变化不交付旧片段，提示刷新核权。

## 6. 必测用例（正例 + 反例）

1. Java 单元测试（扩展 `ProductsTest.java` + 新增 `KnowledgeLockTest.java`）：
   - 并发两次首次绑定仅一次成功；停用后再绑定新来源被拒绝；同源修复升修订使旧 `expectedRevision` 失效；
   - RAGFlow / Dify 分页读取正常与越界/撤权拒绝；FastGPT 仅检索拒绝分页；
2. 跨进程接口回归：`tests/platform/knowledge.test.mjs`、`knowledge-revisions.test.mjs`、`documents.test.mjs`、`runtime-knowledge.test.mjs`；
3. 前端测试：`tests/platform-ui/library.test.mjs` 与 `apps/web/tests/integration/knowledge/library-review.integration.ts`。

## 7. 验收命令与完成定义（DoD）

```sh
mvn -f apps/api-java/pom.xml test
npm run platform:verify
npm run typecheck -w @mira/web && npm run test:web && npm run test:architecture
```

- 全部通过，三种产品适配包（RAGFlow / Dify / FastGPT）均具备协议与回环桩测试证据。

## 8. 范围外约束

- 不实现受管远端索引副本 `035`、不实现跨产品迁移或联合多库检索。
