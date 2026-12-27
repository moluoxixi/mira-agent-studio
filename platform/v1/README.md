# Mira 平台接口 v1

Java 和 Hono 的 DB03 回环配置及复验入口见[独立安装](db03.md)。请从各自空目录启动，勿将下列过渡配置直接用于 DB03。

**v1 过渡协议记录 · 仅供版本追溯。** 本文的团队、邀请、应用角色及本地业务审批对应当时实现或旧方案，不是新装要求。现行目标见[企业接入](../../docs/设计/企业接入与管理菜单.md)、[接入契约](../../docs/设计/统一权限系统与接入契约.md)和[专项验收](../../task/01-identity-and-space.md)。

[启动与验证](../../docs/授权部署与联验.md) · [交付边界](../../task/01-identity-and-space.md) · [本批建表范围](schema.md) · [产品包](providers.md) · [组织和人员](directory.md) · [环境与 Agent](environments.md) · [会话](conversations.md) · [审批](approvals.md) · [节点](node.md) · [运维](operations.md) · [工作台库存接入](inventory.md) · [沙箱接口模拟](../tools/aliyun-sandbox/README.md)

本页说明 Java 企业服务与节点协议。数据库使用命名 SQL 和[迁移清单](migrations/manifest.json)。`session` 验证已有成员凭据。工作台请求由 [Workbench](../../apps/api-java/src/main/java/io/mira/platform/Workbench.java) 处理。每个安装只有一个写入方。每家企业可暂不接入，首次绑定后只读访问一个核准的数据集。禁止换源、跨库查询、故障改投或跨栈自动接管。

## 部署和服务端授权

从仓库根运行。`MIRA_PLATFORM_ROOT` 可显式指定根目录。`MIRA_PLATFORM_PORT` 为回环监听端口，0 表示系统分配，未设用 4310。就绪行 `MIRA_PLATFORM_READY http://127.0.0.1:<端口>`。`MIRA_PLATFORM_DB` 指向隔离 SQLite 文件的绝对路径。`MIRA_PLATFORM_CONFIG` 指向下述由部署方维护的 JSON 文件的绝对路径。读配置失败即停止处理，禁止复用过期权限。配置替换用同目录原子重命名。每次鉴权、探测或检索返回后重新读配置，拒绝撤权、范围或连接修订改变的在途结果。

```json
{
  "version": 1,
  "keyEnv": "MIRA_CONTENT_KEY",
  "timeoutMs": 3000,
  "allowLoopback": false,
  "actors": [
    { "tenant": "north", "team": "sales", "actor": "studioUserId", "tokenEnv": "NORTH_ADMIN", "admin": true, "read": true }
  ],
  "sources": [
    {
      "tenant": "north", "id": "manuals", "provider": "dify", "dataset": "12345678-1234-4123-a123-1234567890ab",
      "url": "https://knowledge.example.org", "tokenEnv": "DIFY_KEY", "namespace": "corp",
      "owner": "catalog", "scopes": ["north-manuals"], "proof": "approval-42",
      "browse": true, "expiresAt": 1893456000000
    }
  ]
}
```

- 采用受信连接器固定映射。`namespace` 是稳定服务实例，`owner` 是上游组织。`scopes` 是经过平台核定的实际可读范围标识全集，各标识在安装内跨接入方式唯一。`proof` 引用已核验的上游同一可见范围保证，`expiresAt` 是凭据覆盖范围证明的 UTC 毫秒截止点。部署方须确认凭据不能跨租户读取。无法提供独立固定映射和持续范围保证时，禁止配置。试连成功本身不能证明来源身份。
- `actor`、`team`、来源 `id`、`dataset`、`namespace`、`owner`、`proof`、单个 `scopes` 值及所有外部请求 ID 均须匹配 `[a-zA-Z0-9_-]{1,96}`，其中 tenant、team 采用 `[a-z0-9_-]{1,64}`。部署内标识稳定不可复用。每条身份凭据只核准一个租户、团队与成员组合，管理与整库读取分别授予。`tokenEnv`、`keyEnv` 为大写环境变量名，`keyEnv` 的值为 64 位小写十六进制随机密钥。Bearer 值至少 32 个可见 ASCII 字符，值全局唯一。上游密钥通过环境变量读取，不进入 API 或数据库。允许关闭读取权限、移除成员、撤回映射，停用不释放原来源。
- `timeoutMs` 为 100–30000 毫秒。上游使用 HTTPS，不允许用户信息、查询、片段或跳转。仅显式 `allowLoopback: true` 允许 `http://127.0.0.1:端口` 的隔离联验。三种产品均给服务根 URL。可选 `browse` 缺省关闭。仅 RAGFlow、Dify 可显式设为 `true`，须事先核准整个数据集的文档及片段可见范围。来源配置按 tenant 与 id 唯一，同一租户可有多个待选映射。禁用后也只能续连原身份和范围。到期、映射丢失或修改未复核即停止检索，按原身份重新核验。
- 内部服务只接受 `Authorization: Bearer <值>`。工作台服务从登录会话取成员身份，经服务端映射读取对应凭据。回环端口不提供网页，浏览器不提交或保存此凭据。禁止把凭据、问题或原文写入普通日志。

## 安装与启用

- 按 [Java 构建说明](../../apps/api-java/README.md)准备配置后，在根目录执行 `npm run platform:java`。数据库父目录必须已存在且由运行账号独占。带登录与网关的工作台按[安装步骤](../../docs/授权部署与联验.md)启动。
- 安装空库使用三份有序 SQL。用迁移摘要、实际库结构、安装后端、内容密钥及相邻 `.writer` 目录检查写入权。现有库不自动补表或改写来源。异常留下的写锁须先核实原进程、数据库和未结资源。不要以删锁替代隔离。
- `MIRA_KB_PACKAGES` 可按逗号列出 `ragflow`、`dify`、`fastgpt` 的子集，缺省全部开放。显式空值、重复、已退出的包名或拼错均拒绝启动。停用产品包不会删除绑定。遇到已退出的来源或未核销的旧索引副本时须离线核对，禁止按空租户重新绑定。
- 安装时登记各包的契约、能力和实现摘要。重开时核对本机实现、相应 SQL 和能力记录。部署文件不能自行改写原摘要。版本不匹配时暂停受影响的能力，恢复原已核准的构建及配置后重核。升级需单独核验，禁止手改台账绕过检查。
- `POST /api/v1/session` 的请求为 `{}`，成功返回 `{backend,tenant,team,actor,admin,read}`。一个成员凭据只选择一个企业和团队。企业内可有多个团队，首次绑定的管理团队负责原来源维护。另一团队的管理员不继承维护资格。整库按企业内成员的实际读取资格开放。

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
