# 平台 v1 分项交付与独立后端任务衔接

**环境任务转交。** PF10、PF11 的模拟、旧挂载和执行证据按历史复现。[SB01–SB12](sandbox-delivery.md) 承接新生命周期和恢复契约，正式准入看[两端八格](sandbox-acceptance.md#matrix)。

**原任务与验收记录 · 仅供版本追溯。** 下文的组织定时拉取、团队、邀请、原 194 项、进程内网关和本地业务审批只用于复现历史版本。新装按[业务空间](../docs/设计/业务空间与成员消息.md)、[独立网关](../docs/设计/MCP统一授权网关.md)与 [DB03](../docs/设计/评审稿/企业接入数据库设计.md)核对。现行目标见[企业接入](../docs/设计/企业接入与管理菜单.md)、[接入契约](../docs/设计/统一权限系统与接入契约.md)和[专项验收](../task/enterprise-acceptance.md)。 原编号保留供回溯，按[专项拆分](enterprise-delivery.md)和[双端任务](backend-delivery.md)交付。

[开发总览](README.md) · [实际验证与复跑](platform-acceptance.md) · [启动工作台](../platform/README.md) · [演进方案](../docs/设计/平台演进方案.md) · [审核报告](../docs/设计/方案多维度审核报告.md) · [逐表批次](../docs/设计/评审稿/DB01-分阶段实施清单.md) · [双端核验](../docs/设计/评审稿/双后端一致性与防漂移.md) · [数据库场景](../docs/设计/评审稿/数据库验收场景.md)

**执行入口**　后续按[八阶段、24 项独立后端任务](backend-delivery.md)安排开发，按[BA01–BA64](backend-acceptance.md)分别验收。登录、配置、对话、审批、执行、后台、治理与恢复均由所选实现负责。原前端构建只维护一份。5.1 C 决定数据库按模块分批实施，并未授权两种后端互相依赖。

**已交付的过渡范围 `f53ec6e`**　浏览器访问 NestJS 工作台，后者将企业身份核验、知识库和目录交给 Java 或 NestJS 企业服务。两种服务各有独立控制库，共用协议、迁移、命名 SQL 和样例。原账号、Agent、会话、任务和审批仍由 NestJS 维护。Java 入口尚未独立运行完整产品。

每个租户可以暂不接入，首次绑定后固定一个知识源。不同企业可以选用不同产品。绑定停用仍保留原身份。文档由上游维护，工作台按核定的整库范围只读访问。管理员在配置 Agent 时选定环境，每个协作方独立绑定。对话入口只使用已发布的配置。

## 本批已实现的范围

下表按 PF 编号跟踪开发分工和可复验结果。编号后的字母与 DA 号对应设计验收章节。**表内证据仅覆盖列出的行为**，原 61 项与已审设计中的业务、数据库场景继续按原编号核对，不将整组标记为通过。

| 任务与责任 | 前置 | 已交付的结果和失败处理 | 复验入口 |
| --- | --- | --- | --- |
| PF01 · 集成 · B、DA16、DA18 | 无 | 按部署选企业服务实现，应用共享迁移。缺包、结构或摘要异常、写锁占用、换后端打开原库均拒绝 | [部署约定](../platform/v1/README.md) · [存储对照](../tests/platform/storage.test.mjs) |
| PF02 · 双端 · T、DA01 | PF01 | 按部署预配凭据解析租户、团队、身份及管理权。拒绝跨企业和离职访问 | [身份配置](../platform/v1/README.md) · [归属隔离](../tests/platform/binding-isolation.test.mjs) |
| PF03 · 知识接入 · K、DA02 | PF01 | 三种外部只读包独立启用。试连不带用户问题。拒绝缺包、越界、错误响应，不重定向或改投 | [产品合同](../platform/v1/providers.md) · [Java](../apps/api-java/src/main/java/io/mira/platform/knowledge) · [NestJS](../apps/api/src/modules/tenant-knowledge/providers) |
| PF04 · 双端 · K、DA02、DA16 | PF02、PF03 | 首次探测再绑定。重放返回原回执，拒绝并发异源、同源别名占用及停用后换源 | [绑定](../tests/platform/knowledge.test.mjs) · [并发与占用](../tests/platform/binding-isolation.test.mjs) |
| PF05 · 双端 · K、DA02 | PF04 | 检索与原引用回读均复查权限和修订。失权不外发，在途撤权不交付，区分无命中与服务失败 | [检索](../tests/platform/knowledge.test.mjs) · [修订变化](../tests/platform/knowledge-revisions.test.mjs) |
| PF06 · Web · K、V | PF01、PF04、PF05 | 原工作台统一登录。服务端核对会话、企业、团队、成员、管理与阅读资格。切换账号或团队清除旧值，迟到响应不得显示。仅首次允许选源 | [知识库](../apps/web/src/features/knowledge/pages/Knowledge.vue) · [交互](../tests/platform-ui/library.test.mjs) · [网关联验](../tests/platform-ui/enterprise.test.mjs) |
| PF07 · 联调 · B、K、DA18 | PF04、PF05 | 同样请求分别发给两个企业服务进程。逐端断言来源、状态、正文、外发次数和存储结果，避免两端同错通过 | [进程夹具](../tests/platform/fixture.mjs) · [验收记录](platform-acceptance.md) |
| PF08 · 原工作台 · W24、DA07–08 | 独立 | 修正原 NestJS 重试后批准重复增加尝试号的问题。第 4 次失败，重试生成待批的第 5 次，批准和回执重放仍是第 5 次。旧决定不能推进新尝试 | [运行回归](../apps/api/tests/integration/operations/operations.integration.ts) · [页面重放](../apps/web/tests/integration/tasks/task-detail.integration.ts) |
| PF08B · 工作台和独立仓储 · DA08、DA11 | PF08 | 通过受信签发服务与真实 MCP 访问独立库存账本。核对商品、数量、复核人和原操作号。按单查回成功或拒单。出库已确认但回答中断时，原经办人核对后可按回执办结，不重复扣库 | [接入](../platform/v1/inventory.md) · [原始字段](../apps/web/src/features/operations/components/OperationResult.vue) · [运行回归](../apps/api/tests/integration/operations/operations.integration.ts) |
| PF09A · 双端 · T、D、DA01 | PF02 | 按企业定时读取受信完整快照并计算差异，预览并核准高影响变更，支持单人离职优先。失败不推进游标，旧快照不复权 | [团队页](../apps/web/src/features/teams/components/EnterpriseDirectory.vue) · [目录规则](../platform/v1/directory.md) · [目录回归](../tests/platform/directory.test.mjs) |
| PF10A · v1 双端协议 · E、DA03–04 | PF02 | 核验阿里云或 OpenSandbox 与 Codex 或 DSH 的组合证明，绑定环境和 Agent 发布版本。协作链按各自版本解析，拒绝调用时覆盖、失效组合及循环依赖 | [环境准入](../platform/v1/environments.md) · [组合测试](../tests/platform/environments.test.mjs) · [会话](../tests/platform/conversations.test.mjs) |
| PF10M · 本地模拟 · E、W | PF10A、PF11B | 依照阿里云极速版和 E2B 接口，验证创建、查重、暂停、终止、挂载与回读。双端分别用 Codex、DSH 绑定演练审批后重建同一会话。模拟结果不得用于正式准入 | [接口范围](../platform/tools/aliyun-sandbox/README.md) · [协议](../tests/platform/aliyun-sandbox.test.mjs) · [审批与重建](../tests/platform/aliyun-recovery.test.mjs) |
| PF11A · 双端 · W、DA07–08 | PF08 语义、PF10A | 首次执行前审批、驳回、未领取重试和撤回。独立验证第 2 次与第 5 次获批均不再加号。拒绝自批、过期、失权和旧命令误用。批准只进入队列 | [审批规则](../platform/v1/approvals.md) · [审批回归](../tests/platform/approvals.test.mjs) · [第 5 次领取](../tests/platform/runtime-jobs.test.mjs) |
| PF11B · 运行与节点 · W、R、DA05、DA08–10、DA17 | PF05、PF10A、PF11A | 单槽、单 Agent 演练。领取、取上下文、冻结、保存、释放分步核验。删除临时目录后从独立副本恢复原会话的提问和摘要。错卷、缺副本、旧租约和撤权不能继续 | [工作区](../tests/platform/workspace.test.mjs) · [任务](../tests/platform/runtime-jobs.test.mjs) · [现权](../tests/platform/runtime-knowledge.test.mjs) · [重建](../tests/platform/reference-node.test.mjs) |
| PF12A · 双端 · K、DA02、DA13 | PF05 | 按权限从 RAGFlow、Dify 分页读取文档和片段。重核当前文档和授权，拒绝越界页、已撤权、异源或失效文档。FastGPT 仅检索引用 | [浏览用例](../tests/platform/documents.test.mjs) · [产品包](../platform/v1/providers.md) |
| PF12B · 工作台 · K、DA02、DA13 | PF06、PF12A | 企业知识库接入 Agent、对话、审批与后台任务。按当前账号映射只读资源，保留外发授权、上下文过滤及引用权限。连接修复后要重新确认外发，原审核者权限不改变申请配置版本 | [工作台网关](../apps/api/src/modules/platform/enterprise.ts) · [审批、检索与撤权](../tests/platform-ui/enterprise.test.mjs) |
| PF13A · 运维 · DA15、DA18 | PF01 | 离线检查历史与 v1 副本、密封备份、隔离还原预览。禁止自动激活、恢复写入或触发外发 | [操作说明](../platform/v1/operations.md) · [备份回归](../tests/platform/operations.test.mjs) |
| PF14A · 发布 · B、DA16、DA18 | PF07、PF13A | 独立空库按清单创建，核对已批结构、依赖、归属和版本。在 M0、M1 提供盘点与风险信息 | [批次映射](../platform/v1/schema.md) · [结构回归](../tests/platform/storage.test.mjs) |

## 未结 PF 项如何承接

[BE 对照](backend-delivery.md#coverage)保留以下依赖和现场条件。补入原 PF 未单列的四项责任，分别是独立发行和引导、原工作台契约、每端唯一任务写者、隔离实测与差异阻断。仅做完下表不足以证明双端完整。PF11C 的执行前置按所用环境判断，阿里云实机待通知不阻塞 OpenSandbox 的独立验证。

以下事项保持开放。每项验收分别记录 Java 和 NestJS 的构建、供应商版本、输入、期望结果、实际结果和拒绝证据。无相应条件时不开放该项真实能力。

| 工作与负责范围 | 依赖与下一步 | 验收条件 |
| --- | --- | --- |
| PF07B · 产品包现场联调 | PF03–PF07。RAGFlow 和 Dify 已完成本机产品联调，FastGPT 已过协议测试。目标部署逐包核实版本及凭据 | 各包分别复验试连、命中、无结果、原引用、越权拒绝、超时、撤权、审计和限流。不得用另一产品的成绩代替 |
| PF09B · 企业身份与目录 | PF09A。对接企业登录、权威目录采集、分页和事件增量、复职审批与交接 | 断点重取不丢人，来源冲突和半页失败不错误停用，调岗与复职不能继承已失效授权 |
| PF10B · 云环境与原生 Harness | PF10A、PF11B。阿里云暂止于 PF10M。待其他系统对接完成并收到通知后再做云端联调。逐项验证账号、地域、模板、镜像、凭据、真实分配和销毁 | 每个后端分别验证四种组合。销毁后重挂持久盘或注入已核实副本，复核原生会话历史、工具上下文和隔离。无证明时保持不可用 |
| PF11C · 等待、协作和外发 · DA06–11、DA17 | 相应环境的 PF10B 及 PF13B 所需保护。接入 v1 节点执行中审批、原生轮次、数字员工调度、多 Agent 执行、外部回执与对账。PF08B 仅覆盖原工作台 | 使用各自环境及稳定的业务委托号，换运行号不重复外发。未知结果先核对。事件缺口、迟到回执、未结占用和协作方失效均需单独验证 |
| PF12C · 上游授权与历史责任 | PF07B、PF12B。按部署验明整库授权、内容范围变化及当前服务凭据，核查旧资料和副本责任 | 无有效证明时拒绝检索和展示。旧绑定或未核销的副本不得作为空租户重新绑定 |
| PF13B · 治理 · DA06、DA12–15、DA18 | PF02、PF13A。真实对外写入前核工具授权、业务回执、通知投递、预算和费用。另核质量、留存、删除与独立见证 | 重复结算、旧快照复权、未决即删及无证明接管均被拒绝，恢复后业务账与权威回执一致 |
| PF14B · 存量与发布 | PF07B、PF09B、PF10B、PF11C、PF12C、PF13B 中所启用能力。逐项完成 M0–M6 | 核对历史归属、差异、回退、版本兼容与单写交接。无权威证据保留原路径，禁止自动接管旧库 |

## 实施顺序与回退

按[批准的 194 项清单](../docs/设计/评审稿/DB01-分阶段实施清单.md)分三批核对 83、83、28 项。常规控制库 174 张，另有条件 14、升级 2、见证 2、节点本地 2。本次仅在隔离控制库安装 73 张，其中第 1 批 40 张、第 2 批 33 张。详细表号与用途见[本批安装范围](../platform/v1/schema.md)。后续只在相应模块具备前置条件时补迁移和双端测试。

企业功能沿用原工作台。停用企业服务后，依赖资料的操作须停止。不能删除映射或回到旧部署级知识库绕过访问检查。已有新业务事实时，先冻结并对账，再按 M0–M6 逐项处置。不得轮流用两种后端打开同一安装。
