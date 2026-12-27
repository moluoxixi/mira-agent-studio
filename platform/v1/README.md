# Mira 平台接口 v1

Java 和 Hono 的 DB03 回环配置及复验入口见[独立安装](db03.md)。请从各自空目录启动，勿将下列过渡配置直接用于 DB03。

**v1 过渡协议记录 · 仅供版本追溯。** 本文的团队、邀请、应用角色及本地业务审批对应当时实现或旧方案，不是新装要求。现行目标见[企业接入](../../docs/设计/企业接入与管理菜单.md)、[接入契约](../../docs/设计/统一权限系统与接入契约.md)和[专项验收](../../task/01-identity-and-space.md)。

[启动与验证](../../docs/授权部署与联验.md) · [交付边界](../../task/01-identity-and-space.md) · [本批建表范围](schema.md) · [产品包](providers.md) · [组织和人员](directory.md) · [环境与 Agent](environments.md) · [会话](conversations.md) · [审批](approvals.md) · [节点](node.md) · [运维](operations.md) · [工作台库存接入](inventory.md) · [沙箱接口模拟](../tools/aliyun-sandbox/README.md)

## 部署和服务端授权

新安装使用 [DB03 配置、独立密钥及见证](db03.md)。[Java 主程序](../../apps/api-java/src/main/java/io/mira/platform/Main.java)只装配 DB03。工作台登录、端口、启动命令和首装步骤见[部署与联验](../../docs/授权部署与联验.md)。

## 安装与启用

[三份旧迁移](migrations/manifest.json)仅供离线辨识和归档核验。原有团队和固定映射不得作为新安装的成员或授权来源。历史控制库可用[隔离核对工具](operations.md)检查，不能由当前 Java 或 Hono 直接接管。

## 知识库 HTTP

POST `/api/v1/knowledge/{操作}`。请求为 `application/json` 的 UTF-8 对象，上限 32 KiB。成功 HTTP 200，JSON 直接返回，不加外层。错误仅返回 `{"code":"..."}`。认证失败 401 UNAUTHENTICATED，缺操作权限 403 FORBIDDEN，不可见或资源不存在 404 NOT_VISIBLE，字段缺失、空标识、null、错型、额外字段或未知操作 400 INVALID_REQUEST。输入禁止传入 tenant、team、actor、库地址、包标识、密钥或环境覆盖。

`status` 表示 `{"state":"unbound","revision":0}` 或 `{"state":"ready","revision":1,"provider":"dify","bindingId":"…","sourceId":"manuals"}`。已绑状态可为 ready、offline、blocked。撤回映射、缺包、凭据失效或证明过期时显示 blocked，明确停用保持 offline。`catalog`、`probe`、`bind`、`disable`、`repair` 需要管理员资格。`search` 与 `citation` 需要明确的整库读取资格，与管理资格独立。

绑定归属其他团队时状态另含 `canManage:false`。有效读取权且已启用文档浏览时另含 `canBrowse:true`。已有读取授权失效时可返回 `canSearch:false`。调用方还须核对会话中的 `read`。状态可见不代表可以读取。停用、撤下映射或密钥轮换都不释放旧范围或已登记的凭据归属。

工作台先探测再提交。探测的 `confirmation` 关联管理员、接收方、证明与访问修订。早期 v1 曾允许直接调用省略确认值，这一行为不属于正式契约。传入旧确认值返回 409 RECONFIRM_REQUIRED。工作台检索带 `expectedRevision`，服务端也接受省略它的调用。显式修订不符时在外发前拒绝。工作台网关对绑定、修复强制要求确认值，检索要求修订号。网关另行核对工作台外发授权。

| 操作 | 请求对象 | 成功结果及约束 |
| --- | --- | --- |
| catalog | `{}` | `{"providers":["ragflow","dify","fastgpt"],"sources":[{"sourceId":"manuals","provider":"dify"}]}`。只返回本租户可用的待选项，已绑定后限同源。来源列表按 id 升序 |
| status | `{}` | 当前 status，所有在册成员可见 |
| probe | `{"sourceId":"manuals"}` | `{"ok":true,"sourceId":"manuals","provider":"dify","confirmation":"…"}`。仅用无敏探测词，不写绑定，不返回命中内容 |
| bind | `{"sourceId":"manuals","requestId":"req1","confirmation":"…"}` | 返回首次 ready status。试连后事务内争用租户、原始身份和实际范围，首次 revision=1。同请求同内容不再外发，重放原结果，状态另查。相同请求号改内容 409 SUBMISSION_CONFLICT，其他请求重绑 409 SOURCE_LOCKED。其他租户重复占用 409 SCOPE_CONFLICT |
| disable | `{"revision":1}` | 按预期修订置 offline 并递增，保留身份、范围与引用。不外发 |
| repair | `{"sourceId":"manuals","revision":2,"confirmation":"…"}` | 只接受同源同范围，经试连后新增连接修订，返回 ready status。允许同源别名与凭据轮换。来源改变 409 SOURCE_MISMATCH |
| search | `{"query":"制度","expectedRevision":1}` | `{"items":[{"citationId":"…","documentId":"d","chunkId":"c","title":"标题","text":"原文","score":0.9}]}`。query 非空、最多 5000 个 Unicode 码点，前后空白去除，按上游顺序最多 4 条。零命中返回空数组 |
| documents | `{"expectedRevision":1,"page":1}` | 返回 `{items:[{id,title,ready}],page,more}`。仅授权浏览的来源开放。页码 1–10000，每页至多 12 项 |
| chunks | `{"expectedRevision":1,"documentId":"d","documentPage":1,"page":1}` | 返回 `{items:[{id,text,truncated}],page,more}`。重新核对该文档仍在指定文档页、可用且索引就绪，再按片段页读取。每段显示至多 4000 个 Unicode 码点 |
| citation | `{"citationId":"…"}` | 返回原命中对象，不重查同名上游文档。限原成员及原团队，核当前绑定、权限、范围和连接修订，旧版或越权不可见 |

修订号为正安全整数，过期或重复停用 409 RECONFIRM_REQUIRED。缺绑定、停用、证明不足、不可达或包缺失 503 CAPABILITY_UNAVAILABLE。上游返回其他数据集 409 SOURCE_MISMATCH，限流 429 RATE_LIMITED，响应无法识别 502 UPSTREAM_INVALID，超时 504 UPSTREAM_TIMEOUT。禁止重试到其他来源。未完成写入或无法确认当前权限时丢弃本次结果。停用后重试原申请不得重开检索。响应加 `Cache-Control: no-store`。
