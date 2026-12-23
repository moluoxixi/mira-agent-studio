# Mira 开发待办与验收总览

**授权专项 · [本机部署](../docs/授权部署与联验.md)与[历史逐项证据](authorization-evidence.md)。** [AZ01–AZ18](authorization-delivery.md#steps) 细化 BE、IX、MG。原 10 项任务和 84 项用例有本机基线。[AZ11–AZ18](authorization-delivery.md#reuse-work)承接[32 项工具与复用](authorization-acceptance.md#reuse-cases)和[20 项复审场景](authorization-acceptance.md#continuity-cases)，52 项待验，共 [136 项验收](authorization-acceptance.md)。按工具开放、A/C 适用范围、在途取票、核权与实际出站分别举证。企业可保留现有签发端，独立权限产品另验 OIDC。

**沙箱专项 · 待开发。** [SB01–SB12](sandbox-delivery.md#steps) 细化双端 BE 任务，[SA01–SA56](sandbox-acceptance.md) 补验挂载、销毁后原生恢复和交接。先证明 Fast 跨节点可恢复，并行核阿里云协议模拟。收到实联通知前不碰云资源。分开记录两端与两种 Harness 的[八格证据](sandbox-acceptance.md#matrix)。

**企业接入和网关。** [IX11–IX13](enterprise-delivery.md#plan) 覆盖空间来源、切换与共享。[MG07–MG09](mcp-authorization.md#work) 覆盖独立部署、门户代办写和跨库故障。用例分列 [EA49–EA78](enterprise-acceptance.md#spaces) 与 [MC29–MC48](mcp-authorization.md#cases)。先冻结契约，分别验 J、N，关停两端单验 G。仓储路径已有本机证据，完整 EA 和 MC 清单未验完。

**MCP 授权专项 · [本机进度与剩余条件](authorization-evidence.md)。** [统一授权网关](../docs/设计/MCP统一授权网关.md) · [MG01–MG09 分工](mcp-authorization.md#work) · [MC01–MC48 验收](mcp-authorization.md#cases)。内部任务与对外应用分别证明身份，由独立网关 G 逐次验权、按需获取或复用业务凭据并代发。外部应用可经授权代表用户写入。对外调用不经过工作台登录，但必须通过所访问服务的授权入口。

**当前范围**　[企业接入 IX01–IX13](enterprise-delivery.md) · [新增验收 EA01–EA78](enterprise-acceptance.md) · [管理菜单](../docs/设计/企业接入与管理菜单.md) · [权限契约](../docs/设计/统一权限系统与接入契约.md) · [数据库 DB03](../docs/设计/评审稿/企业接入数据库设计.md)。Mira 不再自管人事、应用角色分配和业务审批。原 61 项的邀请、团队、业务授权和审批内容按本轮子任务替换，历史勾选不转入新版本。

**当前开发主线**　[两套独立后端的 24 项任务](backend-delivery.md) · [64 个独立验收用例与入口清单](backend-acceptance.md) · [本轮审核](../docs/设计/方案多维度审核报告.md#backend-review)。用同一份原 Vue 工作台，Java 和 NestJS 各自从空库安装到完整办理和恢复。先分别验证 BE01，严禁依赖另一端的业务、登录或调度。

**现有实现和先前证据**　[PF 分项进度](platform-delivery.md) · [本机记录](platform-acceptance.md) · [历史安装附件](../platform/README.md)。现行工作台仍由 NestJS 承接业务，企业服务可选 Java 或 NestJS。下方原有任务与勾选按原版本保留，按[对应表](backend-delivery.md#coverage)进入逐端验收。

[库存联调记录](../platform/v1/inventory.md)证明历史版本曾对接独立仓储。目标需在企业完成审批，工作台仅核提交意图与原单结果，分别执行 EA25–EA36 和 BA46–BA49。

<a id="arch"></a>
**以下专项保留旧问题及当时的实现记录。** 已调整的权限、工作台和企业办理以 BE、IX、MG 为开发入口，以 BA、EA、MC 为验收依据。各专项原编号用来追溯问题，不重新开放团队、账号或本地业务批准。

## 运行架构专项

[运行环境](../docs/设计/技术设计/11-运行环境/README.md) · [部署与恢复](../docs/设计/技术设计/20-部署与恢复/README.md) · [技术设计](../docs/设计/技术设计/README.md)

| 编号 | 优先级 | 设计与验证范围 | 现场边界 |
| --- | --- | --- | --- |
| ARCH-01 | P0 | [任务事件](../apps/api/src/modules/jobs/job-events.ts)与业务变更同事务提交，[DB03 回滚测试](../apps/api/tests/integration/jobs/job-events.integration.ts)通过 | 历史审核样本只读，不补造业务事件 |
| ARCH-02 | P0 | [正式任务 SSE](../apps/api/src/protocols/job-events.ts)、两端同步、慢读断开、撤权关闭与轮询降级通过 | 生产代理需核验缓冲及空闲断开 |
| ARCH-03 | P0 | [前端接收器](../apps/web/src/features/tasks/job-stream.ts)支持游标补读、过期重置、去重，已验证第 10 至 30 条断点和分页并发。[持续订阅测试](../scripts/events-profile.ts)核对 35 端共 52,605 次接收、280 次重连 | 正式任务接口覆盖，草稿和外部 A2A 保留原协议 |
| ARCH-04 | P0 | [协议](../packages/runner/src/runtime-protocol.ts)和[执行通道](../packages/runner/src/harness.ts)统一，两种引擎分别在两种沙箱完成多轮任务。[核验镜像摘要](../scripts/worker-pins.ts)，回退时分别核对两种引擎 | 缺握手字段或构建摘要不符时拒绝执行 |
| ARCH-05 | P1 | [远程适配器](../apps/api/src/modules/execution/remote-runner.ts)已验证幂等启动、状态查询、回执补传与取消，HTTPS 代理丢失启动与动作响应后可恢复 | 跨主机需验证 HTTPS 和时钟 |
| ARCH-06 | P1 | [独立执行节点](../apps/executor/src/main.ts)可并行工作、排空退出，[双进程试验](../tests/integration/executor/takeover.integration.ts)通过 | 仅隔离执行分布式部署，控制平台仍为单写 |
| ARCH-07 | P1 | [任务租约](../apps/api/src/modules/jobs/job-ownership.ts)原子领取、续租、过期再领取、代次切换及迟到提交拒绝通过 | 控制端失去执行权后暂停，须核对续办 |
| ARCH-08 | P1 | [节点回执库](../apps/executor/src/journal/worker-log.ts)用 WAL 暂存摘要，确认后清理，[重启、失联和乱序测试](../tests/integration/loopback/executor.integration.ts)通过 | 恢复只凭业务检查点，不依赖容器文件 |
| ARCH-09 | P1 | 强制停止节点后备用节点完成原交互，模拟模型仅调用一次。原节点重启后核对旧容器回收，取消先于启动及待回收记录单独复核通过。另验[业务丢回执](../apps/api/tests/integration/http/product-acceptance.integration.ts) | 控制端重启保留进度后暂停，不保证进程无缝切换 |
| ARCH-10 | P1 | [终态提醒](../apps/api/src/modules/jobs/terminal-notices.ts)通过授权、幂等、核对、退避与人工查询的[自动测试](../apps/api/tests/integration/inbox/notify.integration.ts)。另用本机 HTTPS 验签并模拟回执断线 | 默认关闭，企业接收端需联合验签、回查 |
| ARCH-11 | P2 | [一次性预热](../packages/runner/src/warm-pool.ts)在 Docker 和 OpenSandbox 分别领取两个不同容器，排空后计数为零 | 用可控容量信号验证真实容器，实际水位需按部署测定 |
| ARCH-12 | P2 | [接入示例](../deploy/sandbox/example_engine.py)通过版本、两轮受控交互和回收验证 | 业务端仍只开放 DSH 和 Codex |

## 技术改造专项

**2026-12-15 · NestJS + Fastify。** [HTTP 入口](../apps/api/src/bootstrap/http.ts)异步初始化，保留 Node 监听接口。[根模块](../apps/api/src/http/http.module.ts)注册会话、静态资源、任务、治理和外部接入。[工程与模块](../docs/设计/技术设计/01-工程与模块/README.md)说明公开入口、共享组件和回归方法。会话、普通问答和权限保留在数据库，启用 S3 后按类型保存原件、知识正文、文稿、证据和导出文件。详见[文件与数据](../docs/设计/技术设计/17-文件与数据/README.md)。

### 后端工程规范

- **按业务模块组织路由。** 账单、知识库、任务等模块各自注册路由。应用入口负责组装模块和公共中间件，启动入口负责监听端口及管理数据库、队列和沙箱的启停。
- **隔离 HTTP 与业务逻辑。** 控制器负责校验输入、调用服务和转换响应。服务通过参数接收必要依赖、调用者身份和取消信号，不直接依赖 NestJS 或 Fastify 的请求对象。跨模块调用走公开的服务接口。
- **统一处理公共逻辑。** Nest 守卫按入口核验身份，异常过滤器统一转换错误，Fastify 钩子生成请求编号、记录脱敏日志并确认写入。服务层核验团队、资源和操作权限，后台任务与 HTTP 请求复用同一套授权规则。
- **每批变更都要可验证。** 在业务层测试权限和状态变化，在 HTTP 层测试成功、参数错误、未登录和无权访问。合并前通过类型检查、相关回归测试和构建。

### 版本变更与验收

- [x] **接口和启动对照。** 相同脚本核对 18 组请求的路径、状态、关键响应字段、错误和会话行为。验证开发、生产和同一 DB03 版本回退，另做版本变更与回滚演练。
- [x] **流式响应和负载。** 覆盖 NDJSON 首事件、断连取消、A2A SSE 重订阅、MCP Streamable HTTP 实际客户端与撤权重试。目标部署容量继续按产品 12 联验。

- [x] **模块边界。** 拆出任务、数字员工、运行上下文、协作和模型调用。编辑器、工作台、任务中心和员工页面按职责拆分。执行[依赖检查](../tests/architecture/module-boundaries.test.ts)和[界面交互回归](../apps/web/tests/integration/inbox/inbox-navigation.integration.ts)。
- [x] **故障和并发。** 核对[队列释放](../apps/api/src/infrastructure/queue/queue.test.ts)、[停机顺序](../apps/api/tests/integration/platform/shutdown.integration.ts)、[请求重放与授权过滤](../apps/api/tests/integration/jobs/conversations.integration.ts)、[状态与时间线](../apps/web/src/features/tasks/presentation.test.ts)。两个服务实例可独立关闭，关闭时停止直连推理并结清预留。

### 配套能力

| 能力 | 已实现的行为 | 验证 |
| --- | --- | --- |
| 过载保护 | 事件循环、V8 堆或配置的 RSS 达到阈值时暂停接收重任务。已有流、查询和取消仍可用 | [HTTP 回归](../apps/api/tests/integration/http/nest-fastify.integration.ts) |
| 入口限流 | 登录、注册按来源分别限流，可通过 Redis 共享。429 不扣业务额度 | [来源与账号](../apps/api/tests/integration/http/nest-fastify.integration.ts) · [Redis 联验](../tests/stack/files.integration.ts) |
| 流式上传 | 原件逐件加密上传，限制大小和数量，按登录与业务记录绑定，断连和过期时回收 | [PostgreSQL 和对象存储联验](../tests/stack/files.integration.ts) |

## 功能待办与验收

[技术设计](../docs/设计/技术设计/README.md) · [交互设计](../docs/设计/交互设计/README.md)

| 清单 | P0 | P1 | P2 | 合计 | 主要内容 |
| --- | ---: | ---: | ---: | ---: | --- |
| [权限与数据防泄漏](permissions-and-data-protection.md) | 12 | 5 | 1 | 18 | MCP 对外开放、JWT 隔离、数字员工、Skill 空间、外发与撤权 |
| [AI 回答质量管理](ai-answer-quality.md) | 3 | 3 | 0 | 6 | 发布前考试、回答核验、纠错、抽查和版本对比 |
| [业务办理、团队使用与上线保障](product-readiness.md) | 5 | 7 | 0 | 12 | 操作、授权、恢复、知识、待办、数字员工和上线 |
| [成本管控与运营管理](cost-control-and-operations.md) | 3 | 7 | 2 | 12 | 计量、配额、账单、运营监控和成本分析 |
| [日志中心](log-center.md) | 4 | 8 | 1 | 13 | 运行追溯、审计、检索、告警联动和归档 |
| **开发待办小计** | **27** | **30** | **4** | **61** | 按功能安排开发 |
| [Bug 与产品问题](../issue/agent-v3.md) | 12 | 6 | 0 | 18 | 8 个 Bug、3 项架构偏差、4 项已确认决策、3 项能力缺口 |

问题清单保留具体故障和回归场景，开发清单描述功能交付。两边有重叠，排期时合并关联项。问题 01–12 沿用原编号，13–18 为本轮新增。表中为立项总数，未勾选项仍需验收。

阅读时，SEC 指权限与防泄漏，QA 指回答质量，COST 指成本与运营，LOG 指日志。MCP 让助手和应用调用工具或业务系统，A2A 让助手之间交办任务。JWT 是一种可用于证明身份或访问权限的凭证，Skill 是助手可复用的工作方法。回执指业务系统返回的受理或执行结果。

## 如何决定试点范围

- **P0**　优先处理会丢数据、漏查、误判、越权、重复办理或算错费用的问题。用模拟业务验收，接入真实数据前完成对应的权限、数据保护和恢复检查。
- **P1**　补齐团队使用和持续运营。涉及跨团队知识、正式制度、数字员工上岗或远端协作时，相应检查应在启用该项能力前完成。
- **P2**　有实际规模需求后，再做跨团队 Skill 分发、扩展成本核算、优化建议与历史归档。

### 哪些功能共用一组回归

| 先解决的问题 | 对应工作 | 最直观的通过条件 |
| --- | --- | --- |
| 数字员工代办时可能扩大权限 | [SEC-01 至 03](permissions-and-data-protection.md#sec-01) 与 [产品 03](product-readiness.md#product-03) | 企业侧能核实委托人、工号和事项。个人委托只用双方共同权限，能派岗位任务的人不能借此看受限明细 |
| 同一个 Agent 并发处理多人的任务 | [SEC-11 至 12](permissions-and-data-protection.md#sec-11) | 让后发的查询先返回，身份、文件和结果仍归各自任务。注销一个会话不影响另一个 |
| 其他应用直接调用 MCP | [SEC-09 至 10](permissions-and-data-protection.md#sec-09)、[SEC-11](permissions-and-data-protection.md#sec-11)、[SEC-13](permissions-and-data-protection.md#sec-13) | 无需进入 Mira 工作台，服务端网关核验应用与实际身份。不同企业和服务的权限不互通，一个应用超限不挤占其他应用的额度 |
| 专属 Skill 被其他助手或工号复用 | [SEC-14](permissions-and-data-protection.md#sec-14) | 仅获准的助手和工号可在规定范围内使用，不能凭 Skill 获得业务数据权限 |
| 内容在协办、评审、日志或撤权后再次流出 | [SEC-04 至 06](permissions-and-data-protection.md#sec-04) 与 [产品 04](product-readiness.md#product-04) | 未获准的接收端收不到资料，撤权后旧链接、历史结果和导出均不能继续泄露 |
| 回滚改了草稿，刷新服务打断工作 | [01](../issue/agent-v3.md#issue-01)、[02](../issue/agent-v3.md#issue-02)、[09](../issue/agent-v3.md#issue-09) | 回滚后未发布内容保留，原样刷新不暂停派单 |
| 审批依据变了，错答仍能发布 | [03](../issue/agent-v3.md#issue-03)、[04](../issue/agent-v3.md#issue-04)、[14](../issue/agent-v3.md#issue-14) 与 [QA-01](ai-answer-quality.md#qa-01) | 批准的试跑可追溯，负责人填反时拦截发布 |
| 交办丢失末尾要求，表格漏行 | [06](../issue/agent-v3.md#issue-06)、[13](../issue/agent-v3.md#issue-13) 与 [QA-02](ai-answer-quality.md#qa-02) | 复核能看全文，1,000 行库存核对能找出第 253 条异常 |
| 统计、限流和扣费互相矛盾 | [08](../issue/agent-v3.md#issue-08)、[12](../issue/agent-v3.md#issue-12)、[15](../issue/agent-v3.md#issue-15) 与 [COST-01](cost-control-and-operations.md#cost-01) | 等待审批不扣次数，1 次成功运行调用 3 次模型仍显示运行成功率 100% |
| 业务已送达却收不到结果 | [17](../issue/agent-v3.md#issue-17)、[产品 01–02](product-readiness.md#product-01) 与 [LOG-03](log-center.md#log-03) | 不重复提交，删除聊天后仍可按操作编号核对 |

[LOG-01 至 04](log-center.md#log-01) 提供事件、权限与审计记录供复核。其余 P0 包括[原文核验](ai-answer-quality.md#qa-03)、[价格和单次任务上限](cost-control-and-operations.md#cost-02)、[业务授权、数据保留与恢复](product-readiness.md#product-03)。

### 后续问题如何分工

| 问题 | 关联工作 | 边界 |
| --- | --- | --- |
| [05](../issue/agent-v3.md#issue-05)、[18](../issue/agent-v3.md#issue-18) | [产品 07](product-readiness.md#product-07)、[QA-03](ai-answer-quality.md#qa-03) | 先用本地样例验证引用，再核实原库授权与制度换版 |
| [07](../issue/agent-v3.md#issue-07)、[10](../issue/agent-v3.md#issue-10) | [产品 01–02](product-readiness.md#product-01)、[LOG-06](log-center.md#log-06)、[LOG-08](log-center.md#log-08) | 先保护请求和回执，接入具体服务时验证远端续查和拒绝原因 |
| [11](../issue/agent-v3.md#issue-11)、[16](../issue/agent-v3.md#issue-16) | [产品 11](product-readiness.md#product-11)、[产品 08](product-readiness.md#product-08) | 试岗确认与审批资格独立核验，不允许自批或无人处理 |

## 三个旧试点的复核边界

三个试点都按[权限验收方法](permissions-and-data-protection.md#verification)分别检查有权、无权和中途撤权，覆盖本人直接使用、个人委托数字员工和岗位工作。权限专项与业务功能共用证据。对外 MCP 还需用独立外部应用与业务方联验。

| 业务场景 | 正常情况 | 故意制造的异常 | 建议保留的证据 |
| --- | --- | --- | --- |
| 门店交接与库存核对 | 员工独立上传、补充、下载，核对行数和人名 | 交换负责人、遗漏一批、重复处理一批 | 脱敏样表、逐行差异、覆盖数量和导出结果 |
| 企业制度查询 | 回答可定位到有效版本、适用范围和原文 | 更换版本、撤回权限、提供冲突制度 | 两个角色的核验结果、版本号、复核记录 |
| 模拟采购与复核 | 经办人确认，另一位有资格者在企业系统批准，仓储只生成一张单 | 重复点击、断网、重启、删除聊天 | 操作编号、对端单数、审批决定、回执和费用 |

使用隔离环境与虚构或脱敏数据，不向真实业务系统提交采购、付款或删除操作。样例金额、比例和数量用于复现行为。正式额度、评测通过线、数据保留期及恢复目标由对应负责人结合试点设定。

## 怎样记录完成

每项在对应清单内勾选一次，记录验收版本、场景、实际结果和脱敏证据位置。关联问题可复用同一份证据，逐项核对通过条件。尚未接入或未实测的部分保持未勾选。页面类任务还需检查桌面及手机的初始和滚动状态，页头与首个内容区至少间隔 16px，禁用控件通过提示说明原因和恢复条件。
