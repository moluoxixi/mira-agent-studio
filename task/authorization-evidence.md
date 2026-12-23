# 授权专项联验记录

[完整用例](authorization-acceptance.md) · [任务](authorization-delivery.md) · [部署与业务步骤](../docs/授权部署与联验.md) · [复审](../docs/设计/方案多维度审核报告.md#auth-review)

**版本说明。** AC01–AC84 保留旧程序的历史结果。下文[复审实测及反例](#review-baseline)限定了旧结论的适用范围，曾走通的主路径不能覆盖新增反例。[AC85–AC116 工具与复用](authorization-acceptance.md#reuse-cases)和[AC117–AC136 授权生命周期与并发](authorization-acceptance.md#continuity-cases)合计 52 项待实施、待验。原 84 项中的受影响分支也须复跑。参见[串行对照](#pressure-baseline)和[各任务待补证据](#new-evidence)。

本次核对对象为企业模式的原 Vue 工作台、Java 或 NestJS、独立权限服务、网关、采购门户与同级青禾仓储工程。测试使用隔离目录、一次性本机账号和真实 HTTP 服务。故障分支使用测试进程控制回包、断连、时钟和事件次序。此前用内置浏览器另走两套后端的登录、申请、审批后查单，并在可选受管库存 MCP 安装查询 120 箱。此前另从空目录安装持钥、续签和岗位三种配置，Java 与 NestJS 各验一次，共六组。库存样本为独立本机仓，未连接生产仓。

**判读方式**　“闭环”指本机配置走通该行的业务主路径。“部分”指已执行部分分支，右列列出待补内容。“待验”指主要依赖或该能力未交付，即使有相邻证据也不计通过。旧版 84 行中 52 行本机闭环、32 行部分、0 行待验。右列和原用例共同定义剩余工作。生产放行仍须按每行全部条件核对。

| 命令 | 成功 | 所验证的范围 |
| --- | ---: | --- |
| `npm run authorization:verify` | 167 | 原前端构建、Java 打包、独立服务类型检查、专项进程与协议测试 |
| `npm run platform:verify` | 152 | 两端平台、存储、知识库协议、环境及工作区等既有专项 |
| `npm test` | 680 | 原项目测试入口，含历史模式回归 |
| 在库存工程执行 `npm run check` | 9 | 独立仓储类型检查、企业接口、并发扣减与原协议回归 |

上述数字是自动化测试项，不能相加换算成 AC 用例通过数。`oidc-provider` 会报告已经读取过表单。当前端点先校验唯一参数、客户端和资源，再把原始表单交给提供方继续校验授权码及 PKCE。未关闭该提示。

**可复核数据**　授权码与企业同意后，门户和原工作台单独申请 `MILK-01` 一件，审批前后库存均为 120，执行后 119。拒绝样本 `OAT-04` 申请 10、库存 8，结果为拒绝，回执前后均为 8。零窗口下关闭和开启在途合并，20 笔业务访问分别发生 20 和 1 次保管读取，缓存命中均为 0。两个网关进程竞争原单，仅 1 项有效投递、1 张企业申请。最终许可响应丢失时，核对确认未发前为 0 次提交。正缓存合并组 20 笔并发读取，取消其中一笔，仓储收到 19 笔。独立对外网关切换签发方时，丢失首次出库响应的原单仍只有一次写、一份申请，执行后余量 119。

**历史补充样本**　两个独立租户分别使用同名经办人和相同业务键，一方执行后库存 119，另一方仍为 120。两个显式批准的库存读工具按顺序调用三次，业务签发 1、命中 2、仓储收到 3、用量 3。单一策略版分别验证内部本人、岗位、内部限时委托、门户代办、应用自身，仓储收到五份不同的实际凭据。对续签注入范围扩大、响应丢失和旧保管快照，均未重复使用原代次。

**运行限制**　单安装固定租户和仓储目标。仅预登记双人签名的独立对外网关有受限签发方交接。受管远端 MCP 为可选单跳读。独立权限产品在本机签发不透明业务票。可选 DPoP 或同机共享保管轮换，不接受 mTLS 持钥票。未接企业现有 IdP、云上凭据托管或跨机多活。联合签发采用两个本机服务。控制器按绑定联验交接、回执办结及第二次计算。阿里云仅用 HTTP 模拟卷，OpenSandbox 用受信节点复制目录，均未接实际集群或模型。DB03 表数和退役清单由 [存储测试](../tests/platform/storage.test.mjs) 核对。物理库和目标职责的关系见[部署说明](../docs/授权部署与联验.md#持久化和恢复)。

<a id="targeted-checks"></a>

## 2026-12-23 补充复核与修复验证

**前后对照**　青禾仓储保持 `3318a90`。Mira 原程序 `9fbee5a` 的 149 项授权测试通过，另测 12 个样本，8 个通过、4 个失败。旧意图重确认后仍有一条待领材料，关闭后重启和企业终态先到两组各有两条，预期只留一条无关等待。缺受托方绑定时把合法调用误报为入参错误。未观测到重复写入。

**复验版本**　Mira `7c4ff55`。原 12 个样本已纳入本次 167 项授权测试，按下表原分组复验全部通过。后续扩充的故障分支不重复计入这 12 个样本。重派测试替换同端口的权限服务后先核对公开发现文档，六路并发复验 42 次均通过，未重试同意提交。见[复验步骤](authorization-acceptance.md#cleanup-cases)。

| 场景 | 样本 | 结果和证据 |
| --- | ---: | --- |
| 上游注销超时 · AC12 | 2 通过 | J、N 各一次。上游接收注销后不答复。等待超时期间旧 Cookie 已不能继续，重复退出不再调用上游，接口报告本地退出且未完成上游注销。恢复权限服务后门户可另行查询 |
| 逐单独占写票 · AC38 | 1 通过 | 两次独立确认得到不同的原号和写票，G 与 W 各自的凭据摘要逐笔对应，均为独占。换数量、用只读入口、拿前一笔证明或读票写入均未增加申请。两单待批，库存 120 |
| 仅凭读权限找回 · AC77 | 1 通过 | 门户未收到首次响应。在隔离库把意图截止时间调到过去，换只读会话后用原键和摘要找回。错人、错应用或错摘要同未找到，权威失联返回 503。实际一写一读，回读已保存回执未访问仓储，余量 119 |
| 脱离工作台核单 · AC78 | 2 通过 | J、N 分别复核新策略，停原写工具、撤门户授权、停工作台并移开测试数据库。独立服务按原投递和新只读策略核单，未写入 Mira 通知。移除核对资格后第二单待核，未补写 |
| 旧轮回调 · AC29、AC76 | 1 通过 | 延迟第一轮真实回调并重复通知，旧轮不能推进新轮，第二轮并发继续仅一次发件 |
| 仓储独立检查 · AC67 | 1 通过 | 只改变仓储自省得到的经办人、原应用、网关客户端、目标或主体，五种异常均未受理。恢复正确响应后一次通过 |
| 意图更换 · AC40、AC76 | 1 通过 | 原意图过期后两次重提均被拒。按原语义重确认，旧轮待领数 1 → 0，原号不变，历史两条。新轮仅一次申请，审批前库存仍为 120 |
| 清理中断 · AC76、AC79 | 1 通过 | 关闭已提交，保管库内旧密文损坏。重启后两条待领材料只剩无关查询一条，继续成功一次后清零。旧轮投递为 0 |
| 终态先到 · AC79 | 1 通过 | 正式回执先到，待领查单材料由一条降为 0，保留无关查询一条。原单一写，回读终态未新增仓储查询 |
| 交换失败分类 · AC15、AC67 | 1 通过 | 缺受托方、缺主体票、错应用、错资源均未进入交换。不支持交换、无目标票、错票种、错签发方、错受众、缺客户端也都被拒。十组均无备用包调用和仓储投递。合格对照只发一笔 |

**恢复与并发**　[首次领取](../tests/authorization/interaction.test.mjs)及[企业通知与受限核单](../tests/authorization/events.test.mjs)覆盖保管方拒删、删除未生效、清理确认提交中断、保管目录缺失、空闲到期和进程重启。待核时不回滚终态，原库恢复后确认一次。已占用但交付不明的凭据不重领，到期后删除。无归属证据时保持隔离。撤权、退出和迟到回调均不影响无关等待。已发查询仍计量，旧进度不覆盖终态。

**错误分层**　[外部工具及采购门户](../tests/authorization/custody.test.mjs)区分工具参数错误 `-32602` 与授权失败 `result.isError=true`、`structuredContent.code=target_authorization_unavailable`。十组均核策略版、受控原因和脱敏响应。[Java、NestJS](../tests/authorization/usage.test.mjs)对同一缺绑定样本均返回 HTTP 503 和 `TARGET_AUTHORIZATION_UNAVAILABLE`，门户返回 503 排查提示。原工作台[客户端](../apps/web/src/shared/http/client.test.ts)保留错误码，不自动重试。

**本机判定**　AC15、AC40、AC76、AC79 的主路径已闭环。AC67 的实际企业受托链、AC12 的全量订阅仍在待验范围。两套常规验收种子用本地测试账号分别提交和复核，只变更 10 条原规则的包摘要。策略从第 3 版升到第 4 版。重启后四项仓储操作均可用，待审、未结交互、原单及投递均为 0。未开启共享保管或写票复用。共享保管故障注入只在独立数据目录进行。

**单开验证**　另用隔离安装顺序运行 Java 与 NestJS，每次一个 Mira 业务后端、四个独立服务，另一后端未启动。各从 HTTP 逐字节比对工作台 133 个 HTML、JS 和 CSS 文件。两端均走通企业登录、库存查询、本人确认、补授权、审批、执行、回执和注销，库存 120 → 审批后 120 → 执行后 119，均为一张申请、两读一写，退出后旧会话返回 401。

**原有界面证据**　此前在隔离续签安装中用内置浏览器核对门户库存读策略。期限填 9 秒时提交禁用，悬停提示可填 10 至 300 秒。改为 180 秒可提交。第 2 版待审及作者撤回后均保留第 1 版生效。此次复验采用 HTTP 和客户端测试，未重新做浏览器目测。

## AZ01 · 接入

| 场景 | 本机范围 | 测试 | 已核对和未覆盖的条件 |
| --- | --- | --- | --- |
| AC01 | 闭环 | [usage](../tests/authorization/usage.test.mjs)、[custody](../tests/authorization/custody.test.mjs) | 按原应用预授权已有读票，两端和门户均按需领取，未走专用委托。 |
| AC02 | 闭环 | [workbench](../tests/authorization/workbench.test.mjs)、[gateway](../tests/authorization/gateway.test.mjs) | 仅登录时未签业务票，S256、本人同意、返回继续后实际查询。 |
| AC03 | 闭环 | [custody](../tests/authorization/custody.test.mjs) | 真实 ID Token、UserInfo 票、MCP 票及另一客户端仓储专票均未发件，审计仅分包和固定原因，对外不返原票。 |
| AC04 | 部分 | [admin](../tests/authorization/admin.test.mjs)、[gateway](../tests/authorization/gateway.test.mjs)、[custody](../tests/authorization/custody.test.mjs) | 三种取票源及工具参数越界已验，未接第二业务目标。 |
| AC05 | 闭环 | [custody](../tests/authorization/custody.test.mjs)、[capabilities](../tests/authorization/capabilities.test.mjs) | 缺受众、非活动、越权、错主体、受托方错配均未发件。自省证据齐全后真实不透明票通过。 |
| AC06 | 闭环 | [capabilities](../tests/authorization/capabilities.test.mjs) | 两端登录可用，未登记返回不可用及空动作，普通用户无管理权，零原单、交互和仓储投递。 |

## AZ02 · 登录和退出

| 场景 | 本机范围 | 测试 | 已核对和未覆盖的条件 |
| --- | --- | --- | --- |
| AC07 | 闭环 | [workbench](../tests/authorization/workbench.test.mjs)、[usage](../tests/authorization/usage.test.mjs) | 两个独立安装正常登录。浏览、试连无业务取票。 |
| AC08 | 闭环 | [issuer](../tests/authorization/issuer.test.mjs)、[workbench](../tests/authorization/workbench.test.mjs) | 双端更换签发者、授权与令牌端点、JWKS、UserInfo、S256 及站外返回均拒绝。 |
| AC09 | 闭环 | [issuer](../tests/authorization/issuer.test.mjs)、[login](../tests/authorization/login.test.mjs) | 并发只消费一次，错误状态、浏览器、签发者、租户、nonce、验证器以及更换接入代次后的旧回调均不建会话。 |
| AC10 | 闭环 | [issuer](../tests/authorization/issuer.test.mjs)、[login](../tests/authorization/login.test.mjs)、[workbench](../tests/authorization/workbench.test.mjs) | 错签、时间、受众、azp、UserInfo 冲突、未知键刷新次数、换键及停键均已验。只登记单一受众。 |
| AC11 | 部分 | [workbench](../tests/authorization/workbench.test.mjs)、[events](../tests/authorization/events.test.mjs)、[transfer](../tests/authorization/transfer.test.mjs)、[federation](../tests/authorization/federation.test.mjs) | 同名不同人、成对标识、上游停用和应用准入已验。仅接 C 档，B 档不放行。 |
| AC12 | 部分 | [workbench](../tests/authorization/workbench.test.mjs)、[events](../tests/authorization/events.test.mjs) | 本端注销、网关离线补投、门户隔离已验。[两端上游注销超时](#targeted-checks)已验，全部订阅待验。 |

## AZ03 · 发布策略

| 场景 | 本机范围 | 测试 | 已核对和未覆盖的条件 |
| --- | --- | --- | --- |
| AC13 | 闭环 | [admin](../tests/authorization/admin.test.mjs)、[usage](../tests/authorization/usage.test.mjs) | 两端独立送审及复核。构件变化封闭业务，重审后按新版本恢复。作者自行复核、旧摘要和损坏正文均被拒。 |
| AC14 | 部分 | [admin](../tests/authorization/admin.test.mjs)、[capabilities](../tests/authorization/capabilities.test.mjs)、[usage](../tests/authorization/usage.test.mjs)、[assignments](../tests/authorization/assignments.test.mjs) | 漏装包、摘要错配、岗位错误模式、跨范围成员组合均拒。续签期限越界提示、改正和撤回已验，其他控件的键盘与提示仍需抽验。 |
| AC15 | 闭环 | [usage](../tests/authorization/usage.test.mjs)、[custody](../tests/authorization/custody.test.mjs) | 真实交换并核受众和来源。[十种异常](#targeted-checks)均未投递或回退，合格对照只用目标票。 |
| AC16 | 部分 | [usage](../tests/authorization/usage.test.mjs)、[custody](../tests/authorization/custody.test.mjs) | 企业专用委托已验。厂商特定 OBO 未接入。 |
| AC17 | 闭环 | [assignments](../tests/authorization/assignments.test.mjs)、[gateway](../tests/authorization/gateway.test.mjs) | 看板只能查库存，冒用个人及提交申请均拒。无派工或跨仓时岗位不能发件。 |
| AC18 | 闭环 | [dpop](../tests/authorization/dpop.test.mjs)、[custody](../tests/authorization/custody.test.mjs) | 仓储授权码绑定 P-256。读缓存同票逐次生成 DPoP，旧证明、错钥、错目标、错摘要和降级均拒。未启用 mTLS，持证票拒用。 |

## AZ04 · 内部操作

| 场景 | 本机范围 | 测试 | 已核对和未覆盖的条件 |
| --- | --- | --- | --- |
| AC19 | 部分 | [workbench](../tests/authorization/workbench.test.mjs)、[agents](../tests/authorization/agents.test.mjs) | 经办人按本人权限查询，未建立两仓、跨作者完整样本。 |
| AC20 | 部分 | [agents](../tests/authorization/agents.test.mjs)、[dispatch](../tests/authorization/dispatch.test.mjs) | 伪造租约和撤权拒绝。试跑及全部接收方组合未齐。 |
| AC21 | 部分 | [agents](../tests/authorization/agents.test.mjs) | 两个 Agent 使用各自环境并交接。未遍历所有工具缺失及委托链变化。 |
| AC22 | 闭环 | [assignments](../tests/authorization/assignments.test.mjs) | 岗位派工、个人限时同意、跨仓限制、并发、撤销和重启已验。重派期间暂时撤下个人配置，重新配置也不能继承新派工。 |
| AC23 | 部分 | [workbench](../tests/authorization/workbench.test.mjs)、[interaction](../tests/authorization/interaction.test.mjs)、[agents](../tests/authorization/agents.test.mjs) | 首次同意、取消、迟到与显式继续已验，跨租户组合未齐。 |
| AC24 | 闭环 | [agents](../tests/authorization/agents.test.mjs) | 两种测试档各跑 Java 与 NestJS。甲重登后按回执办结，零新增尝试、签发和投递。乙按原绑定、检查点和新租约恢复，恢复期零取票，确认后新增一笔查询。限测试存储，未验真实云和模型。 |

## AZ05 · 外部 MCP

| 场景 | 本机范围 | 测试 | 已核对和未覆盖的条件 |
| --- | --- | --- | --- |
| AC25 | 闭环 | [gateway](../tests/authorization/gateway.test.mjs)、[portal](../tests/authorization/portal.test.mjs)、[usage](../tests/authorization/usage.test.mjs) | 关停业务后端，独立门户完成挑战、发现、S256 及资源访问。 |
| AC26 | 闭环 | [isolation](../tests/authorization/isolation.test.mjs)、[gateway](../tests/authorization/gateway.test.mjs) | 不带票、错票、过期、错租户、受众与客户端分别拒绝，401 挑战、403 范围不足和 400 协议错误分开，仓储零访问。 |
| AC27 | 闭环 | [usage](../tests/authorization/usage.test.mjs)、[gateway](../tests/authorization/gateway.test.mjs)、[events](../tests/authorization/events.test.mjs) | 初始化、目录、心跳零业务访问。关闭可用量查询后，旧目录、缓存和旧交互不能恢复该工具。 |
| AC28 | 闭环 | [usage](../tests/authorization/usage.test.mjs)、[events](../tests/authorization/events.test.mjs) | 保留本人热缓存并停业务端，P、P2 与看板分别取得凭据。撤销 P 后，P2、看板及恢复的工作台仍能独立命中。两端分别核 8 次投递和 4 份凭据。 |
| AC29 | 部分 | [gateway](../tests/authorization/gateway.test.mjs)、[interaction](../tests/authorization/interaction.test.mjs)、[events](../tests/authorization/events.test.mjs) | 缺 URL 能力、换参数、拒绝、错应用、旧轮回调及失序通知已验，丢通知完整矩阵待验。 |
| AC30 | 闭环 | [remote](../tests/authorization/remote.test.mjs)、[provision](../tests/authorization/provision.test.mjs) | 受管库存 MCP 独立登记。两端只向原网关回交一次引用，错票、改参、回环、重放和回调失败均不增发。仅限单跳库存读。 |

## AZ06 · 凭据复用

| 场景 | 本机范围 | 测试 | 已核对和未覆盖的条件 |
| --- | --- | --- | --- |
| AC31 | 闭环 | [usage](../tests/authorization/usage.test.mjs) | 在已核准的门户读组按库存、可用量、库存查询三种商品。一次签发、两次命中、三笔独立访问与计量，窄结果不带库位。 |
| AC32 | 部分 | [events](../tests/authorization/events.test.mjs)、[usage](../tests/authorization/usage.test.mjs)、[isolation](../tests/authorization/isolation.test.mjs)、[dpop](../tests/authorization/dpop.test.mjs) | 覆盖不同租户安装、入口、签发者、用户、应用、密钥、共享撤销和版本隔离。未对同一安装逐个换目标和多资源。 |
| AC33 | 闭环 | [custody](../tests/authorization/custody.test.mjs) | 零缓存时逐次领取同票。声明商品或单据限制的凭据无法按通用读使用，换参数仍拒绝。未开放受限票的专用办理协议。 |
| AC34 | 闭环 | [custody](../tests/authorization/custody.test.mjs) | 59 秒命中、60 秒重新领取。另模拟长寿命仓储票，120 秒命中、175 秒重取，超长入口票和已撤委托均拒。 |
| AC35 | 闭环 | [custody](../tests/authorization/custody.test.mjs) | 20 笔同域冷读分别验单进程、取消一人和双进程。取票 1、1、2 次，仓储及计量 20、19、20 笔。 |
| AC36 | 闭环 | [refresh](../tests/authorization/refresh.test.mjs)、[identity](../tests/authorization/identity.test.mjs) | 两进程竞争仅一个后继，断回包、扩大范围、旧代重放、迟到签发和保管回滚均停。重启后无热缓存。限显式核准的同机门户读。 |

## AZ07 · 仓库受理与核单

| 场景 | 本机范围 | 测试 | 已核对和未覆盖的条件 |
| --- | --- | --- | --- |
| AC37 | 闭环 | [workbench](../tests/authorization/workbench.test.mjs)、[gateway](../tests/authorization/gateway.test.mjs)、[portal](../tests/authorization/portal.test.mjs)、[approvals](../tests/authorization/approvals.test.mjs) | 本人和门户分别提交，授权和审批不扣库，执行一次后按原号核对。 |
| AC38 | 闭环 | [gateway](../tests/authorization/gateway.test.mjs)、[replicas](../tests/authorization/replicas.test.mjs)、[custody](../tests/authorization/custody.test.mjs) | [两单独占写票](#targeted-checks)逐笔对账通过，前笔证明、读票、改量及只读入口未新增申请。 |
| AC39 | 闭环 | [custody](../tests/authorization/custody.test.mjs)、[capabilities](../tests/authorization/capabilities.test.mjs) | 同票两笔写对应独立意图与投递证明。撤能力、改目标或受理方不建新单，原证明重放和跨单均拒。 |
| AC40 | 闭环 | [workbench](../tests/authorization/workbench.test.mjs)、[interaction](../tests/authorization/interaction.test.mjs) | 过期后同号重确认，旧轮待领材料清零，拒旧命令，保留确认历史。新轮获准后只有一次写入。 |
| AC41 | 部分 | [recovery](../tests/authorization/recovery.test.mjs)、[dispatch](../tests/authorization/dispatch.test.mjs) | 仓储接单后丢响应、401、撤单丢响应和最终许可丢失按原号处理。未做全部超时与刷新组合。 |
| AC42 | 闭环 | [recovery](../tests/authorization/recovery.test.mjs)、[gateway](../tests/authorization/gateway.test.mjs)、[dispatch](../tests/authorization/dispatch.test.mjs) | 正式回执与扣减严格核实，撤单、不足拒绝、已受理后失权不向原人披露均已验。 |

## AZ08 · 独立权限产品

| 场景 | 本机范围 | 测试 | 已核对和未覆盖的条件 |
| --- | --- | --- | --- |
| AC43 | 闭环 | [identity](../tests/authorization/identity.test.mjs)、[provision](../tests/authorization/provision.test.mjs) | 两个独立标准客户端和管理账户在空身份库激活、登录，单独核验发现文档、签发与公钥。未接生产身份源。 |
| AC44 | 闭环 | [federation](../tests/authorization/federation.test.mjs)、[identity](../tests/authorization/identity.test.mjs) | 以两套独立本机身份服务覆盖直接登录、联合和独立签发。核未映射同名主体、错浏览器、重放、上游停用后的旧码和旧票。非第三方现场验收。 |
| AC45 | 闭环 | [identity](../tests/authorization/identity.test.mjs)、[login](../tests/authorization/login.test.mjs)、[events](../tests/authorization/events.test.mjs) | 未登记回调、越权范围、缺 S256、本人拒绝、并发、重复兑换、跨客户端及错误验证器均已验。 |
| AC46 | 闭环 | [identity](../tests/authorization/identity.test.mjs)、[gateway](../tests/authorization/gateway.test.mjs)、[usage](../tests/authorization/usage.test.mjs) | OIDC、OAuth 资源、机器分开，UserInfo、自省和 MCP 发现可用，登录票不获业务资格。 |
| AC47 | 部分 | [identity](../tests/authorization/identity.test.mjs)、[workbench](../tests/authorization/workbench.test.mjs)、[events](../tests/authorization/events.test.mjs) | 换键、停键、刷新重放、单应用撤销已验。全部设备和客户端的组合未齐。 |
| AC48 | 部分 | [identity](../tests/authorization/identity.test.mjs)、[events](../tests/authorization/events.test.mjs) | 身份库或独立见证缺失拒启，离线接收方重启后补投。灾备中的旧族、旧码组合待验。 |

## AZ09 · 故障与撤权

| 场景 | 本机范围 | 测试 | 已核对和未覆盖的条件 |
| --- | --- | --- | --- |
| AC49 | 部分 | [events](../tests/authorization/events.test.mjs)、[dispatch](../tests/authorization/dispatch.test.mjs)、[custody](../tests/authorization/custody.test.mjs)、[refresh](../tests/authorization/refresh.test.mjs) | 双端撤权前后、迟到签发、旧代拒用、补投和乱序已验。两个独立节点各自丢通知与提交时序的组合待验。 |
| AC50 | 部分 | [events](../tests/authorization/events.test.mjs)、[custody](../tests/authorization/custody.test.mjs) | 权威失联当次阻断，恢复后重核，序列缺口拦截。未测现场传播上限和陈旧副本。 |
| AC51 | 部分 | [events](../tests/authorization/events.test.mjs)、[workbench](../tests/authorization/workbench.test.mjs)、[agents](../tests/authorization/agents.test.mjs)、[assignments](../tests/authorization/assignments.test.mjs)、[usage](../tests/authorization/usage.test.mjs) | 门户、会话、在职、岗位、工具撤销后重试不复活。未遍历全部策略变更与发件阶段组合。 |
| AC52 | 闭环 | [custody](../tests/authorization/custody.test.mjs)、[recovery](../tests/authorization/recovery.test.mjs) | 无权、429、超时、丢失签发结果、临界到期、503、目标 401 已验。无自动换包、重投或重复写。权威可用后只处理新请求。 |
| AC53 | 闭环 | [interaction](../tests/authorization/interaction.test.mjs)、[replicas](../tests/authorization/replicas.test.mjs)、[identity](../tests/authorization/identity.test.mjs) | 分别验证进程内与共享保管、意图提交响应丢失。共享保管库或见证缺失拒启，恢复同一 DB03 版本的受信保管文件重放仍只一张原单。 |
| AC54 | 部分 | [recovery](../tests/authorization/recovery.test.mjs)、[agents](../tests/authorization/agents.test.mjs)、[refresh](../tests/authorization/refresh.test.mjs) | 隔离票、持有证明、数据库、保管库、测试盘和 MCP 结果已查。外部代理、遥测、运维备份、实机工作盘待核。 |

## AZ10 · 安装、运维与发布

| 场景 | 本机范围 | 测试 | 已核对和未覆盖的条件 |
| --- | --- | --- | --- |
| AC55 | 闭环 | [workbench](../tests/authorization/workbench.test.mjs)、[issuer](../tests/authorization/issuer.test.mjs)、[admin](../tests/authorization/admin.test.mjs)、[usage](../tests/authorization/usage.test.mjs)、[agents](../tests/authorization/agents.test.mjs)、[remote](../tests/authorization/remote.test.mjs)、[isolation](../tests/authorization/isolation.test.mjs) | Java 单开，原 Vue 工作台及授权浏览器流程已验。G 离线入口返回 503，已登录的工作台仍可用，恢复不补发。限本机部署。 |
| AC56 | 闭环 | [workbench](../tests/authorization/workbench.test.mjs)、[issuer](../tests/authorization/issuer.test.mjs)、[admin](../tests/authorization/admin.test.mjs)、[usage](../tests/authorization/usage.test.mjs)、[agents](../tests/authorization/agents.test.mjs)、[remote](../tests/authorization/remote.test.mjs)、[isolation](../tests/authorization/isolation.test.mjs) | NestJS 单开，同一原前端、仓储初值、管理、撤权、授权与用量分别对账。G 离线无直连，重启不补发。限本机部署。 |
| AC57 | 部分 | [gateway](../tests/authorization/gateway.test.mjs)、[portal](../tests/authorization/portal.test.mjs)、[usage](../tests/authorization/usage.test.mjs) | 停 J/N 后采购门户可代办、看板可查询，未接现有企业授权服务器。 |
| AC58 | 部分 | [provision](../tests/authorization/provision.test.mjs)、[login](../tests/authorization/login.test.mjs)、[workbench](../tests/authorization/workbench.test.mjs)、[isolation](../tests/authorization/isolation.test.mjs) | SQLite 新装、独立租户同号、唯一登录及授权重放已验。DB03 空库初始化、条件裁剪和清理压力未完成双端现场验证。 |
| AC59 | 部分 | [admin](../tests/authorization/admin.test.mjs)、[transfer](../tests/authorization/transfer.test.mjs) | 适配包变化时停用、核验、重新审批和升版已验，受限交接可在激活前放弃。历史 Keycloak、代理和双头配置只作为拒绝样本，未完成双端现场验证。 |
| AC60 | 部分 | [usage](../tests/authorization/usage.test.mjs)、[custody](../tests/authorization/custody.test.mjs)、[dispatch](../tests/authorization/dispatch.test.mjs) | 管理页分入口展示 24 小时投递、响应和取票复用。未做跨企业压测与独立计费核销。 |

## 复审补充 61–68 · 接入、主体与代办

| 场景 | 本机范围 | 测试 | 已核对和未覆盖的条件 |
| --- | --- | --- | --- |
| AC61 | 部分 | [capabilities](../tests/authorization/capabilities.test.mjs)、[admin](../tests/authorization/admin.test.mjs)、[usage](../tests/authorization/usage.test.mjs) | 登录可用而 MCP 不合格时入口关闭，W 独立核验。真实企业甲及第二套授权服务待验。 |
| AC62 | 部分 | [capabilities](../tests/authorization/capabilities.test.mjs)、[identity](../tests/authorization/identity.test.mjs) | S256 缺失、仅 plain、端点不一致、资源缺失及公开客户端轮换已验。企业未轮换客户端拒用策略待实联。 |
| AC63 | 闭环 | [transfer](../tests/authorization/transfer.test.mjs)、[recovery](../tests/authorization/recovery.test.mjs) | 独立对外网关双签冻结与交接，仓储丢响应后换签发者及客户端，原号仍只办一单。旧票、旧进程与同号通知分开处理。 |
| AC64 | 闭环 | [transfer](../tests/authorization/transfer.test.mjs)、[events](../tests/authorization/events.test.mjs) | 成对标识、主体变更、缺失冲突、别名改指、同名异人、P2 及双人退回均已核。适用受限交接范围。 |
| AC65 | 闭环 | [assignments](../tests/authorization/assignments.test.mjs)、[usage](../tests/authorization/usage.test.mjs) | 在同一策略版逐次使用本人、岗位、外部代办、应用自身和内部限时委托。五个域和五份凭据，原人及实际执行岗位分别记录。 |
| AC66 | 部分 | [admin](../tests/authorization/admin.test.mjs)、[capabilities](../tests/authorization/capabilities.test.mjs)、[remote](../tests/authorization/remote.test.mjs)、[assignments](../tests/authorization/assignments.test.mjs)、[usage](../tests/authorization/usage.test.mjs) | 漏项、重复、摘要不符、岗位错包、共享混搭和篡改快照均拒。未覆盖所有跨目标模式和管理提示。 |
| AC67 | 部分 | [capabilities](../tests/authorization/capabilities.test.mjs)、[gateway](../tests/authorization/gateway.test.mjs)、[custody](../tests/authorization/custody.test.mjs) | 缺代办关系拒绝原单及补授权。[五项仓储替换和保管异常](#targeted-checks)均已拒。实际企业受托链待验。 |
| AC68 | 部分 | [events](../tests/authorization/events.test.mjs) | 同人第二应用先拒绝再同意，原单和授权隔离。变更接收方与所有浏览器绑定次序待验。 |

## 复审补充 69–76 · 凭据、交接与恢复

| 场景 | 本机范围 | 测试 | 已核对和未覆盖的条件 |
| --- | --- | --- | --- |
| AC69 | 闭环 | [custody](../tests/authorization/custody.test.mjs)、[replicas](../tests/authorization/replicas.test.mjs) | 同一真实票跨进程顺序与并发竞争，异号仅发一笔。重新授权并重新核准后另一原号才可提交。 |
| AC70 | 闭环 | [custody](../tests/authorization/custody.test.mjs) | 零窗口 20 笔读，默认领取 20 次，合并后 1 次，均 20 次业务访问、0 次缓存命中，随后读重新领取。 |
| AC71 | 闭环 | [custody](../tests/authorization/custody.test.mjs)、[refresh](../tests/authorization/refresh.test.mjs) | 两实例拒绝热缓存、保管重取及旧代迟到。可识别授权族时整族停用，获新授权后才放行。未接无法区分票代次的来源。 |
| AC72 | 闭环 | [interaction](../tests/authorization/interaction.test.mjs)、[replicas](../tests/authorization/replicas.test.mjs) | 同机共享及进程内保管分别重启。丢失首用领取响应后旧轮不可重用，重新同意后才投递。未声明跨机保管。 |
| AC73 | 闭环 | [interaction](../tests/authorization/interaction.test.mjs)、[gateway](../tests/authorization/gateway.test.mjs) | 同时两笔无键读反序完成。交互号、参数、修订、取消、状态查询及命令重放独立核对，合法访问各一次。 |
| AC74 | 部分 | [agents](../tests/authorization/agents.test.mjs) | 两个绑定、同尝试和同一委托续办，双击和伪造租约不增单。真实模型与挂载次数尚无厂商证据。 |
| AC75 | 部分 | [agents](../tests/authorization/agents.test.mjs) | 授权早到先等交接，取消和退出后只许清理。长期缺证运维处置及真实节点待验。 |
| AC76 | 闭环 | [interaction](../tests/authorization/interaction.test.mjs)、[workbench](../tests/authorization/workbench.test.mjs)、[replicas](../tests/authorization/replicas.test.mjs) | 迟到回调、失序通知和旧命令不推进新轮。换轮、空闲过期、重启与保管恢复[已复验](#targeted-checks)。 |

## 复审补充 77–84 · 查单、竞争及恢复

| 场景 | 本机范围 | 测试 | 已核对和未覆盖的条件 |
| --- | --- | --- | --- |
| AC77 | 闭环 | [recovery](../tests/authorization/recovery.test.mjs)、[portal](../tests/authorization/portal.test.mjs) | [丢响应且意图已过期](#targeted-checks)后仅读找回。错人、应用、摘要与未知键均不披露原号，权限服务不可用可区分，已保存事实零重查。 |
| AC78 | 闭环 | [events](../tests/authorization/events.test.mjs)、[capabilities](../tests/authorization/capabilities.test.mjs) | [双端停机核单](#targeted-checks)核原投递与新策略。撤原应用不影响独立核对，撤核对资格后待核。 |
| AC79 | 闭环 | [events](../tests/authorization/events.test.mjs)、[recovery](../tests/authorization/recovery.test.mjs)、[workbench](../tests/authorization/workbench.test.mjs) | 企业通知和受限核单先到均关闭未发查单并清票。保管故障不回滚终态。已发读按实计量，迟到进度不覆盖终态。 |
| AC80 | 闭环 | [interaction](../tests/authorization/interaction.test.mjs)、[replicas](../tests/authorization/replicas.test.mjs) | 同修订竞争、旧证明重放、清普通审计和进程重启后仍保留占用。确认历史缺失时拒绝写入。 |
| AC81 | 部分 | [dispatch](../tests/authorization/dispatch.test.mjs)、[events](../tests/authorization/events.test.mjs) | 两端回验前、提交前、已受理后和许可超时均验。一次运行撤权至网关可见为 NestJS 323、470 毫秒和 Java 167、95 毫秒，仅为本机样本。现场最坏上限和空间移出仍待验。 |
| AC82 | 闭环 | [replicas](../tests/authorization/replicas.test.mjs)、[dispatch](../tests/authorization/dispatch.test.mjs)、[recovery](../tests/authorization/recovery.test.mjs) | 双发件者竞争、回验响应丢失、发送意图已提交但应答未知、仓储接单丢响应后换实例不重写。未真实断电。 |
| AC83 | 部分 | [login](../tests/authorization/login.test.mjs)、[identity](../tests/authorization/identity.test.mjs)、[events](../tests/authorization/events.test.mjs)、[workbench](../tests/authorization/workbench.test.mjs)、[assignments](../tests/authorization/assignments.test.mjs) | 同人多设备、错受众和重放、单独撤应用、岗位撤销、认证器重置使旧刷新族失效均验。所有通知接收方组合待验。 |
| AC84 | 部分 | [identity](../tests/authorization/identity.test.mjs) | 本机不透明票须在线核验，主库倒退或丢失见证拒启。未启用自包含业务票，外部受众旧 JWKS 和独立异地见证待验。 |

<a id="review-baseline"></a>

## 复审实测　历史并发对照与待修反例

**取证范围。** 网关和两端用 `f8f78d2`，独立仓储用 `3318a90`。以隔离本机 HTTP 复核，未连接生产服务。旧版 [gateway](../tests/authorization/gateway.test.mjs)、[dispatch](../tests/authorization/dispatch.test.mjs)、[recovery](../tests/authorization/recovery.test.mjs)、[approvals](../tests/authorization/approvals.test.mjs)、[agents](../tests/authorization/agents.test.mjs)、[replicas](../tests/authorization/replicas.test.mjs)、[interaction](../tests/authorization/interaction.test.mjs)、[refresh](../tests/authorization/refresh.test.mjs) 八个文件合计 66 项通过。它们与此前 167 项有重叠，不相加。下列反例为另做的隔离观察，尚未写入程序回归。旧用例验证的单项行为仍有参考价值，超出其断言的分支须按新版复验。

### 单工具的 20 笔独立查询

单实例、同一人、同一工具、预授权 `exchange`、读缓存 60 秒。每组从冷缓存开始，交换响应设屏障，比较在途合并关闭和开启。Java、NestJS 分别单开，各先完成 20 次准备，再并发确认 20 次。独立门户停两端后并发查询。按接收端 HTTP 路径计数。准入、保管、令牌、自省相加，G 到安装的回验和 W 两类访问另列。每组业务成功 20 笔。

| 入口 | 合并 | 准入 | 保管 | 令牌端 | 自省 | 授权端合计 | W 能力 | W 库存 |
| --- | --- | ---: | ---: | ---: | ---: | ---: | ---: | ---: |
| Java | 关 | 140 | 20 | 20 | 60 | 240 | 20 | 20 |
| Java | 开 | 140 | 1 | 1 | 41 | 183 | 20 | 20 |
| NestJS | 关 | 140 | 20 | 20 | 60 | 240 | 20 | 20 |
| NestJS | 开 | 140 | 1 | 1 | 41 | 183 | 20 | 20 |
| 门户 | 关 | 0 | 20 | 20 | 120 | 160 | 20 | 20 |
| 门户 | 开 | 0 | 1 | 1 | 101 | 103 | 20 | 20 |

每组少 19 次逻辑交换，授权端均少 57 次 HTTP，内部降 23.75%，门户降约 35.63%。内部每笔准入 7 次，准备与确认各 1 次，回验 `check` 3 次、`consume` 1 次，交付 1 次。先验证同一发件阶段哪些取证可共用，不能直接扣除所有回验。合并后门户的 101 次自省仍可能来自不同阶段和验证方。这里未测峰值并发、排队、生产延迟或 A、C 跨工具收益。新版依 [AC107–AC108](authorization-acceptance.md#pressure-cases)、[AC125–AC128](authorization-acceptance.md#continuity-cases)补对照。

### 可复现边界和复验判据

| 历史条件 | 隔离观察与结论边界 | 复验 |
| --- | --- | --- |
| 门户短时续签，读缓存 0，首个刷新响应暂停约 300 毫秒，20 笔并发 | 1 笔完成，19 笔返回 `-32042` 并新增 19 个等待。旧[并发断言](../tests/authorization/refresh.test.mjs#L176)允许竞争者失败，未区分忙与缺同意 | AC121–AC122。每代一次刷新，超时可重试，单纯竞争新增交互为 0 |
| P 代 U 出库已获授权且 `ready`，J、N 分别仅把看板 D 的机器读缓存改为 20 秒 | 原轮查询返回 `-32602`，继续失败。库内仍为 `ready/unsent`，W 未收到申请。未证交易已发 | AC129–AC130。无关改配不失联，同域切换保留原号、封闭旧许可 |
| 门户传同一读幂等键和商品并发两笔，再同键换商品 | 先两次 W 访问，改商品后累计三次。该读键未防重 | AC133。同文只受理一次，异文拒绝，独立键仍逐笔计量 |
| 额度 1，UTC 日界前 15 秒发起待读，次日第 1 秒继续后再查 | 新日实际访问两次。旧[额度检查](../services/gateway/src/journal.ts#L466)按创建日计 | AC134。按发送意图的 UTC 日结算，两实例合计至多一次 |
| 原人、原应用按 `lookupBy=businessKey` 找回已办结原号 | 新增 W 请求 0，仍返回 `after, application, before, intentRevision, quantity, receipt, sku` 等超出找回约定的字段。未证明跨用户披露 | AC135。按找回、进度、回执三种用途及现权核对输出字段 |
| 20 笔等待全部取消后放行迟到取票响应，再发新读 | 原批 W 访问 0，下一笔仍为 `hit`。只核取消者未发不足以证明缓存未回填 | AC98、AC123。交换两个批次到达顺序，核获取代次与取消者独立释放 |
| 读复用窗口 1 秒，命中后时钟前移 2 秒，实际票仍有效 | 旧 `hit` 仍发往 W。实际票的有效期不能替代命中截止 | AC128。截止点两侧核发送依据及旧票使用次数 |
| 同一人同一应用重新独立签发入口票，携旧 MCP 会话，再重连查原交互 | 旧会话返回 404，新会话查原轮为 `-32602`，旧入口仍能看到 `ready`。404 可触发重新初始化，未证明新票是同委托的刷新 | AC132。分别验可证连续和仅同人同应用。重连不得自动提交 |

工具授权与共同委托、跨读写权威起点及许可消费后跨库封存仍需构造专门样本。现有 W 以 `stock.read`、`stock.submit`、`stock.receipt` 区分权限，不能用该结果证明合格统一票的正向路径。见[复审分级和放行条件](../docs/设计/方案多维度审核报告.md#lifecycle-review)。

<a id="pressure-baseline"></a>

## 历史成本对照　同一工具串行三次的 HTTP 计数

**只用于定位成本。** 前次本机评估基于 `f8f78d2`、独立仓储 `3318a90`，使用[工作台](../tests/authorization/workbench.mjs)和[独立门户](../tests/authorization/stack.mjs)隔离样本。每组一个 G 进程，选预授权 `exchange` 包，关闭并发合并。先登录并完成授权，开始观测后每组查三次相同库存，各用独立请求。内部包含每次 `prepare` 与 `confirm`，门户使用 `stock_lookup`。仅按授权端与仓储端收到的 HTTP 路径计数，去掉查询串，不读取请求头、票或业务正文。每组重新起栈。

| 入口 | 读缓存（秒） | 准入读取 | 保管交换 | 令牌端点 | 自省 | 授权端 HTTP 合计 | W 能力探测 | W 查库存 |
| --- | ---: | ---: | ---: | ---: | ---: | ---: | ---: | ---: |
| Java | 0 | 21 | 3 | 3 | 9 | 36 | 3 | 3 |
| Java | 300 | 21 | 1 | 1 | 7 | 30 | 3 | 3 |
| NestJS | 0 | 21 | 3 | 3 | 9 | 36 | 3 | 3 |
| NestJS | 300 | 21 | 1 | 1 | 7 | 30 | 3 | 3 |
| 门户 | 0 | 0 | 3 | 3 | 18 | 24 | 3 | 3 |
| 门户 | 300 | 0 | 1 | 1 | 16 | 18 | 3 | 3 |

准入读取为 `/iam/v1/access/resolve`，保管交换为 `/iam/v1/custody/exchange`，令牌端点为 `/token`，自省为 `/token/introspection`。一轮逻辑交换涉及两个端点。每个热命中内部仍有 7 次准入读取和 2 次自省，对外仍有 5 次自省。各验证方及各阶段可能有独立责任，新版应另加脱敏的验证方、阶段和取证类别再定位可去重项。W 的两个端点不入授权端合计。这里没有对比 A 与 C，也没有测生产时延、吞吐或跨机器收益。

<a id="new-evidence"></a>

## 52 项新版待验清单

**新版取证清单。** 下表只记录待验范围。每项重新填写产品修订、后端或外部入口、G 实例、目标契约、策略修订与证据。原 AC14、AC27、AC31–32、AC35、AC37–39、AC65–66、AC70 等受影响分支重新执行。不能把旧结果加到新分母中计算通过率。

| 任务与编号 | 当前状态 | 须补的独立证据 |
| --- | --- | --- |
| AZ11 · AC85–88、AC119 | 待验 | 配置拒旧、单路由变更与共同契约的影响范围、发布竞争及审计 |
| AZ12 · AC89–92、AC133–AC134 | 待验 | 工具组合、双端工作台、有键读同文与异文、两实例跨 UTC 日的额度对账 |
| AZ13 · AC93–96、AC117–AC118、AC120、AC128 | 待验 | A、C 真实权限与用途隔离、默认写独占、实际票代次、命中截止及 0 窗口 |
| AZ14 · AC97–100、AC121–AC124 | 待验 | 并发获取与全退、刷新唯一后继、超时、分人撤权、429 退避和跨实例结果 |
| AZ15 · AC101–104、AC125、AC127、AC132 | 待验 | 内外分阶段取证、发件前去重与逐笔许可、本端可信上限、入口换票连续性 |
| AZ16 · AC105–108、AC126 | 待验 | 同等业务负载下各端点总量、峰值、排队、尾延迟、失败率和最坏撤权时延 |
| AZ17 · AC109–112、AC131、AC135–AC136 | 待验 | 逐笔证明与首用、旧许可封存、找回投影、审批及协作恢复，原号与企业事实 |
| AZ18 · AC113–116、AC129–AC130 | 待验 | 正常改配、同域换轮与 DB03 版本变更分别验证，方言、回退及三种独立运行证据 |
