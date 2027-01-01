# 企业知识库适配

一个企业可不接入知识库。首次绑定时从该企业已核准的连接中选定一个数据集。启用后只允许停用、同源修复和原范围内的凭据轮换。文档上传、版本、索引与删除由上游产品管理。工作台只展示已获准的文档、片段和引用。浏览器不能指定上游地址、数据集或密钥。

| 可部署产品包 | 整库检索与引用 | 文档和片段浏览 |
| --- | --- | --- |
| RAGFlow (`ragflow`) | 支持 | 核准后可开通 |
| Dify 知识库 (`dify`) | 支持内部数据集 | 核准后可开通 |
| FastGPT 知识库 (`fastgpt`) | 支持 | 未开放 |

产品包清单表示实现能力。真实产品版本与联验范围见[验收记录](../../docs/tasks/01-identity-and-space.md)。自建库与通用接口已退出新安装的接入目录。历史记录只供审计，不会被认领为外部来源。

## 工作台的权限检查

1. 管理员从本租户已核准连接里选择数据集。试连只发送固定探测词。确认时检查连接、授权与来源修订，实际开通前仍须向上游核实整库范围。
2. 浏览、直接查询、任务检索和读取引用分别按当前主体及空间核权。外发前和交付结果前核对授权与修订。修订失效时刷新后重新确认，禁止回落到其他来源。
3. 试连和检索按原请求号对账，外发结果未知时查询原回执。切换身份或空间后不展示上个范围的结果。

## 上游协议

下表基于 2026-12-21 核对的公开协议。产品部署版本和实际访问范围须在目标环境另验。每次检索只向受信地址发送一份 JSON，使用 `Authorization: Bearer`，保留部署前缀，禁止重定向。原始问题只在发起检索时传给已批准的服务。

| 包 | POST 路径和请求 | 成功响应与引用映射 |
| --- | --- | --- |
| [RAGFlow HTTP API](https://ragflow.io/docs/http_api_reference#retrieve-chunks) | `/api/v1/retrieval`。传 `question`、单项 `dataset_ids`、`page:1`、`page_size:4`、`highlight:false`。直接整库请求不加文档过滤 | `code=0`，读取 `data.chunks`。校验 `dataset_id`。用 `document_id`、`id` 定位，取 `document_keyword`、`content`、`similarity` |
| [Dify 内部知识库](https://github.com/langgenius/dify-docs/blob/main/en/api-reference/openapi_service.json#L20720) | `/v1/datasets/{dataset}/retrieve`。传 `query`，实际数据集标识按 Dify 的 UUID 规则配置 | 读取 `records[].segment` 的文档号和片段号。校验回显的数据集及 `document.id`。拒绝已停用的片段，包括 `disabled_at` 非空的记录。正文可附问答内容。无稳定片段标识的外部库返回格式不在此包范围内 |
| [FastGPT 检索接口](https://doc.fastgpt.io/openapi/reference/dataset-search/search) | `/api/core/dataset/search`。传单项 `scope.datasetIds` 和 `query.text`。真实部署使用 24 位十六进制数据集标识 | `code=200`，读取 `data.list`。校验 `datasetId`，用 `collectionId`、`id` 定位。保留问答顺序，取第一项评分。返回索引状态时只接收 `indexStatus=indexed` |

整库响应若回显 `dataset_id`、`datasetId`、`dataset_ids`、`datasetIds` 或 `scope.datasetIds`，必须只指向已绑定的数据集。RAGFlow 的文档聚合也核对数据集，空结果仍检查来源。Dify 的片段须有 `document_id`，嵌套的 `document.id` 不得替代它。

直接整库查询按上游顺序返回最多四条，每条最多 800 个 Unicode 码点。展示限制以外的记录同样参与来源和格式检查。空数组表示无命中，不触发其他包的检索。

## 实时浏览

只有取得整库浏览授权后才可读取文档和片段。服务向原产品发出受限 GET 请求，分页大小为 12。RAGFlow 读取 `/api/v1/datasets/{dataset}/documents` 及其 `/{document}/chunks`，Dify 读取 `/v1/datasets/{dataset}/documents` 及其 `/{document}/segments`。片段读取前重查文档原页，记录移动、未就绪或已停用时要求刷新。返回结果逐项校验，发现数据集或文档不匹配就拒绝整页。过滤停用项后即使本页为空，也按上游总数判断能否翻页。浏览内容不导入本地文档库。

## 复核入口

[共享产品协议](../../apps/api-hono/src/modules/knowledge/providers/) · [Hono 适配](../../apps/api-hono/src/modules/knowledge/products.ts) · [Java 适配](../../apps/api-java/src/main/java/io/mira/platform/knowledge/Products.java) · [协议反例](../../apps/api-hono/src/modules/knowledge/products.test.ts) · [双端检索、分页和引用](../../tests/platform/db03-knowledge.test.mjs)
