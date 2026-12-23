# 企业知识库适配

**v1 过渡协议记录 · 仅供版本追溯。** 本文的团队、邀请、应用角色及本地业务审批对应当时实现或旧方案，不是新装要求。现行目标见[企业接入](../../docs/设计/企业接入与管理菜单.md)、[接入契约](../../docs/设计/统一权限系统与接入契约.md)和[专项验收](../../task/enterprise-acceptance.md)。

一个企业可不接入知识库。首次绑定时从该企业已核准的连接中选定一个数据集。启用后只允许停用、同源修复和原范围内的凭据轮换。文档上传、版本、索引与删除由上游产品管理。工作台只展示已获准的文档、片段和引用。浏览器不能指定上游地址、数据集或密钥。

| 可部署产品包 | 整库检索与引用 | 文档和片段浏览 |
| --- | --- | --- |
| RAGFlow (`ragflow`) | 支持 | 核准后可开通 |
| Dify 知识库 (`dify`) | 支持内部数据集 | 核准后可开通 |
| FastGPT 知识库 (`fastgpt`) | 支持 | 未开放 |

产品包清单表示实现能力。真实产品版本与联验范围见[验收记录](../../task/platform-acceptance.md)。自建库与通用接口已退出新安装的接入目录。旧记录仅用于兼容核对，不会被认领为外部来源。

## 工作台的权限检查

1. 工作台负责人同时具备企业管理权后，在「知识库」核对可用来源。验证连接只发送固定探测词。确认值绑定管理员、来源、范围证明和访问修订。试连成功无法证明上游只允许访问该数据集，部署方须提前核实。
2. 阅读须具备当前企业整库读取资格。原工作台直接检索和 Agent 检索沿用「业务权限与回执 → 外发范围」。按用途核对问题字段、指定助手、直接查询和期限。同源修复改变连接修订，旧外发授权须重新确认。授权失败、凭据过期或越权时不回退到其他来源。
3. 工作台查询携带 `expectedRevision`。独立 v1 任务在依赖知识库时核对 `expectedKnowledgeRevision`。修订不符需要刷新后确认，内部修订字段不发给上游。任务审批和实际执行分别重核相应成员权限。
4. 检索命中按读取者、团队、来源修订保存引用。再次展示前核对当前权限和原引用，停用、撤权或连接变化时不展示旧证据。切换团队、账号或标签页隐藏时清除页面内的结果，迟到响应不得写入新页面。

## 上游协议

下表基于 2026-12-21 核对的公开协议。产品部署版本和实际访问范围须在目标环境另验。每次检索只向受信地址发送一份 JSON，使用 `Authorization: Bearer`，保留部署前缀，禁止重定向。原始问题只在发起检索时传给已批准的服务。

| 包 | POST 路径和请求 | 成功响应与引用映射 |
| --- | --- | --- |
| [RAGFlow HTTP API](https://ragflow.io/docs/http_api_reference#retrieve-chunks) | `/api/v1/retrieval`。传 `question`、单项 `dataset_ids`、`page:1`、`page_size:4`、`highlight:false`。直接整库请求不加文档过滤 | `code=0`，读取 `data.chunks`。校验 `dataset_id`。用 `document_id`、`id` 定位，取 `document_keyword`、`content`、`similarity` |
| [Dify 内部知识库](https://github.com/langgenius/dify-docs/blob/main/en/api-reference/openapi_service.json#L20720) | `/v1/datasets/{dataset}/retrieve`。传 `query`，实际数据集标识按 Dify 的 UUID 规则配置 | 读取 `records[].segment` 的文档号和片段号。校验回显的数据集及 `document.id`。拒绝已停用的片段，包括 `disabled_at` 非空的记录。正文可附问答内容。无稳定片段标识的外部库返回格式不在此包范围内 |
| [FastGPT 检索接口](https://doc.fastgpt.io/openapi/reference/dataset-search/search) | `/api/core/dataset/search`。传单项 `scope.datasetIds` 和 `query.text`。真实部署使用 24 位十六进制数据集标识 | `code=200`，读取 `data.list`。校验 `datasetId`，用 `collectionId`、`id` 定位。保留问答顺序，取第一项评分。Mira 只接收未提供索引状态的旧格式或 `indexStatus=indexed` 的记录 |

整库响应若回显 `dataset_id`、`datasetId`、`dataset_ids`、`datasetIds` 或 `scope.datasetIds`，必须只指向已绑定的数据集。RAGFlow 的文档聚合也核对数据集，空结果仍检查来源。Dify 的片段须有 `document_id`，嵌套的 `document.id` 不得替代它。

直接整库查询按上游顺序返回最多四条，每条最多 800 个 Unicode 码点。展示限制以外的记录同样参与来源和格式检查。空数组表示无命中，不触发其他包的检索。

## 实时浏览

[配置文件](README.md)中的 `browse:true` 仅限获准整库浏览的连接。服务向原产品发出受限 GET 请求，分页大小为 12。RAGFlow 读取 `/api/v1/datasets/{dataset}/documents` 及其 `/{document}/chunks`，Dify 读取 `/v1/datasets/{dataset}/documents` 及其 `/{document}/segments`。片段读取前重查文档原页，记录移动、未就绪或已停用时要求刷新。返回结果逐项校验，发现数据集或文档不匹配就拒绝整页。过滤停用项后即使本页为空，也按上游总数判断能否翻页。浏览内容不导入本地文档库。

## 复核入口

[NestJS 适配](../../apps/api/src/modules/tenant-knowledge/providers/index.ts) · [Java 适配](../../apps/api-java/src/main/java/io/mira/platform/knowledge/Products.java) · [双端分页](../../tests/platform/documents.test.mjs) · [整库授权与引用](../../tests/platform/knowledge.test.mjs) · [工作台会话和审批](../../tests/platform-ui/enterprise.test.mjs)
