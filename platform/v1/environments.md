# 环境与 Agent 版本

**v1 过渡协议记录 · 仅供版本追溯。** 本文的团队、邀请、应用角色及本地业务审批对应当时实现或旧方案，不是新装要求。现行目标见[企业接入](../../docs/设计/企业接入与管理菜单.md)、[接入契约](../../docs/设计/统一权限系统与接入契约.md)和[专项验收](../../task/01-identity-and-space.md)。

PF10 在 Java、NestJS 使用同一份 [SQL](environments.sql) 和 001 迁移。环境固定一个沙箱、一个 Harness 和团队策略，管理员在编辑 Agent 时选择确切版本。执行者提交对话时只给 Agent 和发布版本。协作目标按独立的发布版解析，默认环境只供编辑空白草稿时提示。

**当前联调范围**　[阿里云模拟服务](../tools/aliyun-sandbox/README.md)只供回环接口验证，不能签署部署证明。等其他系统完成阿里云对接并收到通知后，按[沙箱专项](../../docs/设计/沙箱生命周期与会话恢复.md)验证真实账号、地域、模板、AgenticFS 挂载和两种 Harness。OpenSandbox 优先 Fast，另验跨节点副本恢复。下文 v1 样例不能替代新证据。

## 部署证明

部署侧设置 `MIRA_ENVIRONMENTS_CONFIG` 指向独立、仅部署管理员可写的本地 JSON 文件，同时设置 `MIRA_BACKEND_BUILD` 为当前部署构建标识。任一缺失都不开放新组合。服务每次操作读取最新文件，部署侧应在同一目录原子替换。无法解析返回 `503 CAPABILITY_UNAVAILABLE`。旧配置不会自动接替。

[双端测试样本](../../tests/platform/environments-fixture.mjs) 给出完整字段、摘要顺序与四种组合。样本只供本地验收。真实部署必须先在对应云账号、地域、镜像、挂载与后端构建上留下可复查的验收记录。部署者承担核验证明真实性、保存原件和锁定构建标识的责任。当前服务核对受信配置、摘要、有效期和授权，未连接云端查验原始回执，也不自动试跑沙箱。

| 配置 | 约束 |
| --- | --- |
| `version`、`publisher` | 格式固定为 1，发布人是部署侧的独立账号标识 |
| `model` | 已配置的本机模型 `modelId / modelVersion / providerModel / contextTokens`。以不可变版本写入模型表。这里只记录绑定，不负责模型调用 |
| `suites[]` | 每个 `suiteId + suiteVersion` 唯一。含厂商模板、账号范围、地域、启动说明、镜像摘要、适配器、执行通道、Harness、协议、存储、挂载方案、恢复版本、声明引用。沙箱仅 `aliyun / opensandbox`，Harness 仅 `codex / dsh`，存储仅 `volume / copy` |
| `suites[].check` | `backend` 和 `build` 必须匹配当前进程。五项 `policy / allocation / hello / execution / cleanup` 全为 true，`recovery` 为 pass，`expiresAt` 为未过期的毫秒时间戳，`proofRef` 引用检查原件。范围摘要见下文 |
| `suites[].release` | 同一套件版本用递增 `sequence` 追加 `publish / retire / revoke`。每次决定有独立 `proofRef`。恢复已撤回的同版须由部署者用当前证明和更高序号发布，不能覆盖旧记录 |
| `grants[]` | 每租户每套件版本一条。用 `teams[].team` 明确授权团队，`teams[].actors` 明确授权该团队的普通执行者。还须提供递增 `revision`、布尔 `enabled`、策略标识 `policy`、`maxSteps`、`proofRef` 和 `expiresAt`。撤权需保留更高修订的停用记录。团队管理员仅能配置本团队获准的组合 |

范围计算使用 SHA-256，输入为 UTF-8 字段原值，逐项以一个换行分隔，末尾无换行，输出小写十六进制。顺序见样本中的 `scopeHash`。模板摘要覆盖启动配置和镜像，套件摘要覆盖模板摘要和执行、挂载、恢复字段，检查范围再覆盖后端名和实际构建。更换不可变定义要增加套件版本，模板变更也要增加模板版本。授权、证明、发布记录及环境可用性分别检查。同版换证不重写既有绑定。策略标识变更须创建新环境版本。

## HTTP

全部操作使用 `POST /api/v1/environments/{操作}`，沿用平台 Bearer 身份。团队和租户取自已核验身份。除 `resolve` 外限管理员。请求对象严格校验键名。环境与 Agent 标识为 1–64 个英文字母、数字、下划线或短横线。名称为 1–36 个非控制字符且不能全空白。

| 操作 | 请求字段 | 结果 |
| --- | --- | --- |
| catalog | 空对象 | `{suites,environments,agents}`。只给有权且已通过的套件。环境保留历史和 `usable`。Agent 返回 `revision`、可空的 `draft`、降序的 `releases` |
| create | environmentId、name、suiteId、suiteVersion、stepLimit、expectedVersion | 新建传 0，改版传同 ID 当前最大版本。步数在 1 至 maxSteps 之间。返回 environmentId、environmentVersion、revision |
| default / retire / revoke | environmentId、environmentVersion、revision | 返回访问 revision。默认项至多一个。退役和撤销都停止新绑定、发布和新请求，退役可升级为撤销。恢复需新环境版本并重新发布 Agent |
| draft | agentId、name、revision、collaborators、可选的 environmentId 和 environmentVersion、可选的 useKnowledge | 新建传修订 0，修改按当前 Agent 修订。环境两字段须同时给出或同时省略。未绑定可存草稿。useKnowledge 默认 false，开启时复核该租户当前唯一可用绑定。返回 agentId、revision |
| publish | agentId、revision | 复核完整路径、授权依据和原草稿。未绑定或已变化要求重新确认。返回 agentId、agentVersion、revision。发布内容与草稿分开，旧版保留 |
| resolve | agentId、agentVersion | 返回 `{bindings}`，按根在前的深度优先顺序列出到达的每个绑定。不得提交沙箱、Harness 或存储覆盖参数。只做授权核验，不创建运行、实例或计费记录 |

协作列表使用 `[{agentId,agentVersion}]`。本批处理本团队必经协作，直接目标和路径深度各限 16，整个展开列表限 64 项。拒绝环和同一父节点下的重复目标。同一目标经不同父节点到达时保留两条路径。会话服务在自己的事务内调用 `resolvePaths`，根为 `root`，子路径标识由父路径和协作链接标识计算。链接标识为该父节点配置中的目标 Agent ID。

身份缺失、越权、不可见、错误字段、旧修订和准入失效分别返回 401、403、404、400、409、503。团队草稿、发布规格和策略负载使用既有内容加密机制。成功的配置变更在同一事务写审计。用 `node --test tests/platform/environments.test.mjs` 运行两端真实 HTTP 与 SQLite 回归，需先构建 Java。四种组合的受信验收样本通过不能代替正式云端、磁盘恢复、隔离试跑及审批发布流程联验。
