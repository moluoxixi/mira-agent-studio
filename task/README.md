# Mira 交付任务与验收入口

共 **77 张卡**。新增 [T50–T76](#ai-cards) 覆盖对象化数据访问、通用 MCP、AI 辅助创建与能力匹配，本地实现与实测记录见[本轮验收](本轮本地验收.md)。两人盲评和真实现场单列。原 [T00–T49](#cards) 的本地实现和回归见[本地验收记录](本地验收.md)，不计入新增任务的通过数。

[业务设计](../docs/设计/AI辅助创建与能力匹配.md) · [存储与接口](../docs/设计/评审稿/能力目录与创作契约.md) · [对象化规则](../.agents/rules/data-access.md) · [多角度评审](../docs/设计/方案多维度审核报告.md#creation-review) · [AI01–AI27](05-ai-creation-and-data-access.md) · [交付规则](#rules)

控制面任务按[数据与契约附表](../docs/设计/技术设计/22-工程索引/03-数据与契约.md)定位双端仓储，在[领域边界](../.agents/rules/data-access.md#ownership)内完成变更。操作与直接调用者见[操作清单](evidence/db03/操作清单.csv)。

<a id="ai-cards"></a>

## 新增 27 卡的实施顺序

表内列直接前置。各卡的完成定义列本地核对方法，当前状态见[逐项验收](本轮本地验收.md#cases)。T00–T49 只引用本地基线已有的能力和隔离样本，特别是 T43、T18 不代表现场放行。下列新任务不要求先做真实阿里云或 Fast 双节点联验。新增持久化事实先按[职责和唯一键](../docs/设计/评审稿/能力目录与创作契约.md#facts)通过数据评审，避免重复分配原 185 项主责。

**首装只交一套。** 当前没有在用的旧系统。T50 建立新规，T74、T75 收口启动与工作台，其余各卡按实际调用者删改，T76 汇总核验。每项改动先列“保留、替换、移除”，连同工作台、两个服务端、G、契约、测试与示例一次切换。用同一契约创建多个 Agent 业务版本，保留版本冻结、在途核账、撤权和受信恢复。禁止为历史客户端另建入口或补数据转写器。

1. **先验对象化和第七个工具。** T50 用草稿与正式版两个列表、一次保存验明两端可共用对象定义。并行派 T74、T75 清理两处旧入口，同时准备 T57 的门店接口、审查材料和隔离样本。T50 通过后由 T57 验证手动接入，T64 用无工具任务验证 AI 采纳。T51–T55 可按域并行。T56 在 T74、T75 清理后只改有实际使用者的存储。AI 入口不必等整库完成。
2. **接通版本与搜索。** T57 后一支 T58 → T59 验动作后果和版本上限，另一支从 T60 分给 T61、T62，并在 T63 汇合验证目录。T65 和 T66 具备各自前置即可分开做。T67 汇合 T59、T63、T64，先验整套业务能力相容再接 T68。
3. **从一句话跑完真流程。** T65、T66、T68 在 T69 合并，经 T70 隔离试跑后交 T71。T72 在 T67 后可独立做。T73 等试跑与维护可量化，再交 T76 对照两端、同版恢复并核清被替换的入口。所有执行回执限本地替身，真实现场另行通知。

**共享文件要排队合入。** T74 与 T75 共用安装、页面启动与授权样本，T52 与 T59 共用发布入口，T54 与 T58 共用业务原单，T56 与 T57 共用 G 存储，T64 与 T68 共用工作台草稿。先约定唯一对象和字段，功能卡新写法从第一笔就执行[对象化规范](../.agents/rules/data-access.md)，旧语句由对应迁移卡对账。路由装配、契约导出、迁移清单和测试发现按一次一组串行登记。每次合并复跑相关正反例，共用文件不额外产生业务前置。

### 首装入口清理

编号沿用登记顺序。下列两张后补卡与 T50 同批开始，首先验证现有默认启动命令和工作台仍可用。

| 任务与可观察结果 | 牵头 | 直接前置 | 主验收 |
|---|---|---|---|
| [T74 让本地命令和 Java 只启动当前 DB03 安装](cards/T74-db03-entry.md) | 安装与联验 | `T00`、`T01`、`T44`、`T24` | [AI25](05-ai-creation-and-data-access.md#ai25) |
| [T75 工作台只装配当前页面和正式路由](cards/T75-web-entry.md) | 工作台与交互 | `T03`、`T44` | [AI26](05-ai-creation-and-data-access.md#ai26) |

### 对象化读写与现有调用清理

| 任务与可观察结果 | 牵头 | 直接前置 | 主验收 |
|---|---|---|---|
| [T50 用草稿翻页和并发保存验证对象化读写](cards/T50-object-query-pilot.md) | 数据与契约 | `T25`、`T45` | [AI01](05-ai-creation-and-data-access.md#ai01) |
| [T51 隔离安装维护、租户读写和成员同步](cards/T51-scope-repositories.md) | 身份与安装 | `T50`、`T20` | [AI02](05-ai-creation-and-data-access.md#ai02) |
| [T52 迁移技能、发布、模型和知识仓储](cards/T52-resource-repositories.md) | 资源与发布 | `T50`、`T05`、`T22`、`T26` | [AI03](05-ai-creation-and-data-access.md#ai03) |
| [T53 迁移任务、租约和协作的原子读写](cards/T53-runtime-repositories.md) | 执行与协作 | `T50`、`T46`、`T13`、`T29` | [AI04](05-ai-creation-and-data-access.md#ai04) |
| [T54 核对企业原单、岗位事项和结算](cards/T54-business-repositories.md) | 业务与计量 | `T50`、`T24`、`T30`、`T47` | [AI05](05-ai-creation-and-data-access.md#ai05) |
| [T55 迁移核验、材料与网页并验证恢复](cards/T55-governance-repositories.md) | 治理与恢复 | `T50`、`T33`、`T47` | [AI06](05-ai-creation-and-data-access.md#ai06) |
| [T56 清理独立服务的无用读写](cards/T56-service-repositories.md) | 独立服务与存储 | `T50`、`T09`、`T23`、`T74`、`T75` | [AI07](05-ai-creation-and-data-access.md#ai07) |

### 通用工具与发布上限

| 任务与可观察结果 | 牵头 | 直接前置 | 主验收 |
|---|---|---|---|
| [T57 不改平台源码接入新的门店库存工具](cards/T57-generic-mcp.md) | 网关与工作台 | `T50`、`T08` | [AI08](05-ai-creation-and-data-access.md#ai08) |
| [T58 按已核操作后果决定确认与审核](cards/T58-tool-policy.md) | 网关与业务审批 | `T57`、`T09`、`T23`、`T24` | [AI09](05-ai-creation-and-data-access.md#ai09) |
| [T59 把工具和 Skill 版本冻结到发布候选](cards/T59-frozen-bindings.md) | 版本与执行 | `T58`、`T10`、`T11`、`T46` | [AI10](05-ai-creation-and-data-access.md#ai10) |

### 目录与授权搜索

| 任务与可观察结果 | 牵头 | 直接前置 | 主验收 |
|---|---|---|---|
| [T60 资源登记一次，按现权提供能力摘要](cards/T60-capability-records.md) | 目录与来源 | `T57`、`T22` | [AI11](05-ai-creation-and-data-access.md#ai11) |
| [T61 为同一技能声明可替换的业务依赖](cards/T61-skill-requirements.md) | 技能与词表 | `T60`、`T06` | [AI12](05-ai-creation-and-data-access.md#ai12) |
| [T62 自动建立双索引并修复乱序更新](cards/T62-catalog-index.md) | 检索与运维 | `T60`、`T21`、`T31`、`T33` | [AI13](05-ai-creation-and-data-access.md#ai13) |
| [T63 在编辑器和资源搜索中找得到可用项](cards/T63-authorized-search.md) | 资源搜索 | `T61`、`T62`、`T03` | [AI14](05-ai-creation-and-data-access.md#ai14) |

### AI 创作与跨角色补齐

| 任务与可观察结果 | 牵头 | 直接前置 | 主验收 |
|---|---|---|---|
| [T64 可恢复地生成建议并逐项采纳](cards/T64-creation-session.md) | 辅助创作与计量 | `T50`、`T21`、`T31` | [AI15](05-ai-creation-and-data-access.md#ai15) |
| [T65 从文档或已有 MCP 批量接入接口](cards/T65-assisted-mcp.md) | 接入与导入 | `T58`、`T60`、`T64` | [AI16](05-ai-creation-and-data-access.md#ai16) |
| [T66 查重并生成可比较的多文件 Skill](cards/T66-assisted-skill.md) | 技能编辑 | `T63`、`T64` | [AI17](05-ai-creation-and-data-access.md#ai17) |
| [T67 为整项业务挑选能组合的能力](cards/T67-capability-plan.md) | 匹配与领域 | `T59`、`T63`、`T64` | [AI18](05-ai-creation-and-data-access.md#ai18) |
| [T68 用业务描述起草和修订 Agent](cards/T68-assisted-agent.md) | 助手工作台 | `T67`、`T25` | [AI19](05-ai-creation-and-data-access.md#ai19) |
| [T69 离开原稿补齐能力再带回确切版本](cards/T69-dependency-handoff.md) | 跨角色接力 | `T65`、`T66`、`T68` | [AI20](05-ai-creation-and-data-access.md#ai20) |

### 试跑、维护与联合验收

| 任务与可观察结果 | 牵头 | 直接前置 | 主验收 |
|---|---|---|---|
| [T70 用独立题集和隔离试跑验证推荐](cards/T70-proposal-trials.md) | 质量与发布 | `T69`、`T38`、`T12` | [AI21](05-ai-creation-and-data-access.md#ai21) |
| [T71 给受影响的助手批量起升级稿](cards/T71-upgrade-proposals.md) | 版本治理 | `T70`、`T26`、`T48` | [AI22](05-ai-creation-and-data-access.md#ai22) |
| [T72 处理目录异常并核对推荐反馈](cards/T72-catalog-operations.md) | 目录维护与治理 | `T67`、`T48` | [AI23](05-ai-creation-and-data-access.md#ai23) |
| [T73 用十万项资源评测完整任务匹配](cards/T73-matching-benchmark.md) | 质量与容量 | `T70`、`T72` | [AI24](05-ai-creation-and-data-access.md#ai24) |
| [T76 从空库独立复验并核清冗余路径](cards/T76-independent-acceptance.md) | 联合签收 | `T51`、`T52`、`T53`、`T54`、`T55`、`T56`、`T71`、`T73`、`T43`、`T18` | [AI27](05-ai-creation-and-data-access.md#ai27) |

## 原 50 卡的本地复验入口

本地验证使用回环和隔离样本。另有一次获准的[阿里云单实例实测](../docs/设计/沙箱生命周期与会话恢复.md#aliyun-probe)。正式组合、Fast 双节点、企业身份和业务系统联验仍需另行通知。

**复验可从 [T00](cards/T00-db03-install.md)、[T39](cards/T39-fast-contract.md)、[T40](cards/T40-aliyun-reconcile.md) 入手。** 分别证明 DB03 能安全重开、Fast 请求能表达所需限制、阿里云创建丢响应后可以只读核对。三项互不等待，后两项只用本机替身。接入现有企业身份源时无需开发独立签发服务。

[设计取舍与阻断项](../docs/设计/方案多维度审核报告.md#delivery-review) · [授权与待决定事项](../docs/设计/README.md#pending) · [原 50 卡](#cards) · [验收用例](#acceptance) · [交付规则](#rules)

| 交付范围 | 卡数 | 签收依据 |
|---|---:|---|
| Java 控制面、工作台、独立网关、Fast | 37 | 从 [T43](cards/T43-java-release.md) 反查，含本卡。按申报组合单独核实，缺实机证据可交隔离结果，不能签真实运行 |
| 阿里云极速版与 AgenticFS | 4 | [T40](cards/T40-aliyun-reconcile.md)、[T41](cards/T41-aliyun-agenticfs.md)、[T42](cards/T42-aliyun-custody.md) 离线先行。[T19](cards/T19-deferred-aliyun-sandbox.md) 待 AgenticFS 与原生引擎组合联验。它和 Fast 共用执行协议，双方不互为前置 |
| 专项准备单、个人网页、AI 编辑 | 3 | [T28](cards/T28-intake.md)、[T16](cards/T16-personal-web-and-ai-dashboard.md)、[T34](cards/T34-site-ai-edit.md) 分别按能力开放。已选则追加到安装验收，关闭时验证不可越权进入 |
| Hono 独立业务与双端对照 | 5 | [T44](cards/T44-hono-install.md)、[T45](cards/T45-hono-resources.md)、[T46](cards/T46-hono-execution.md)、[T47](cards/T47-hono-operations.md)、[T18](cards/T18-hono-backend-and-full-e2e.md) 已获本地实施授权。按 [DB03 独立安装](../spec/control/db03.md)复核同一组样本。现场另验，未配置时仅 `GET /healthz` |
| 独立身份产品 | 1 | 选用自建签发端时由 [T49](cards/T49-identity-provider.md) 交付，第三方身份源走同组消费端验收 |

这 50 张卡按直接依赖组织，阶段列用于派单。[逐卡验收结果](本地验收.md#cards)区分本机实现、协议模拟与待现场核验。原 T01–T19 的路径保留，职责变更从[分域入口](#acceptance)查。

## 按业务链路复验

1. **能安全进入一个空间。** [T00](cards/T00-db03-install.md) → [T32](cards/T32-audit-and-witness.md) → [T01](cards/T01-db03-and-oidc-login.md) → [T02](cards/T02-business-spaces-and-sp1.md)。先测重开、撤权和跨空间拒绝。T32 后并行做 T31 的合成预留，T01 后可分开做 T03、T04 和 T07。T06 等 T02。
2. **能跑一次并停干净。** T02 后先做 T35 的环境定义和拒绝样本。T35 + T31 → T36 → T37。T36 后可并行做 T21 和 T05。T37 + T21 → T38，再与 T39 汇合至 T17。在此之前断电换节点只用隔离样本。T40 → T41 可独立走，T42 再接 T37。
3. **能发布和提问。** T04 + T06 + T35 → T25。T25 + T38 先验候选失败和缺证拒绝，真实发布另核 T17 或 T19 的确切组合。T10 → T11 → T26 → T12，先用无外部工具的助手，让一次提交只办一笔。T27 验断线补读。选用知识、工具、分发资产时分别追加 T05、T08、T22。
4. **能查回一次出库。** 独立门户由 T07 + T31 → T08 → T09 先验，T23 并行验并发。T09 + T12 → T24，等待审批后只按原号续办。再分头验协作、岗位、核验和恢复。[T43](cards/T43-java-release.md) 在同一安装串起这些记录，使用[连续脚本](01-identity-and-space.md#journey)。

<a id="cards"></a>

## 原任务卡与直接依赖

同一行的依赖须全部满足，另列的“或”只对该项生效。未列条件以卡内准入和所选能力为准。末列为 [DB03 分阶段清单](../docs/设计/评审稿/分阶段实施清单.md)的**验收主责**，覆盖 185 项，每项一次。它不规定建表次序。“—”沿用已有职责或负责跨域验证。未启用的条件项应证明未建、未读写。

### 安装与资源

| 任务与可观察结果 | 阶段 | 直接前置 | DB03 主责编号 |
|---|---|---|---|
| [T00 从空库安装并安全重开 DB03](cards/T00-db03-install.md) | 主线 | 无 | 001、005、013–014 |
| [T32 让关键变更可追查，旧快照不能恢复旧权](cards/T32-audit-and-witness.md) | 主线 | `T00` | 076–077、080、082–083 |
| [T01 企业 OIDC 登录、准入、撤权与退出](cards/T01-db03-and-oidc-login.md) | 主线 | `T32` | 003、006、012、022、195–196 |
| [T02 手动维护平级业务空间与负责人](cards/T02-business-spaces-and-sp1.md) | 主线 | `T01` | 026、068、197–199 |
| [T20 从手动空间切到 SP-1 并核对漏送](cards/T20-space-push.md) | 主线 | `T02` | 066 |
| [T03 按权限显示六组管理菜单并校验深链](cards/T03-workbench-menu-and-settings.md) | 主线 | `T01` | — |
| [T04 维护连接修订和待验模型目录](cards/T04-models-and-connections.md) | 主线 | `T01` | 023–025、046 |
| [T31 首笔付费调用前预留并唯一结算](cards/T31-budget-settlement.md) | 主线 | `T32` | 167–173、188–194 |
| [T21 真实试连、发布模型并设置企业默认](cards/T21-model-probe.md) | 主线 | `T04`、`T36` | 146–147 |
| [T05 锁定租户知识源并按现权检索、阅读](cards/T05-knowledge-single-source.md) | 主线 | `T04`、`T36` | 027–037、136 |
| [T06 编辑 Soul 和多文件 Skill 并发布不可变版本](cards/T06-soul-and-skills.md) | 主线 | `T02` | 047–051 |
| [T22 分发受控引用与经许可的独立副本](cards/T22-asset-delivery.md) | 主线 | `T06` | 063–064 |
| [T49 独立核验企业身份提供方与签发端](cards/T49-identity-provider.md) | 选配 | 无 | — |

### 网关与受控写入

| 任务与可观察结果 | 阶段 | 直接前置 | DB03 主责编号 |
|---|---|---|---|
| [T07 逐工具发布并分别验证两个 MCP 入口](cards/T07-mcp-gateway-dual-entry.md) | 主线 | `T01` | 052–054、056、070、200–203 |
| [T08 按业务系统或工具复用读票并分四笔账](cards/T08-token-reuse-default-c-and-ledger.md) | 主线 | `T07`、`T31` | 160、084 |
| [T23 并发取票、刷新互斥和撤权截止](cards/T23-credential-concurrency.md) | 主线 | `T08` | — |
| [T09 门户独立出库、企业审批和原单找回](cards/T09-controlled-writes-and-receipts.md) | 主线 | `T08` | 161–162、204 |
| [T24 工作台意图确认与等待后按原号续办](cards/T24-task-confirm-and-resume.md) | 主线 | `T09`、`T12` | 065、094 |

### 执行环境与沙箱

| 任务与可观察结果 | 阶段 | 直接前置 | DB03 主责编号 |
|---|---|---|---|
| [T39 提前验证 Fast 1.3.0 的请求、通道和回收限制](cards/T39-fast-contract.md) | 主线离线 | 无 | — |
| [T40 阿里云创建丢响应后只读核对原申请](cards/T40-aliyun-reconcile.md) | 离线 | 无 | — |
| [T41 验证 AgenticFS 动态挂载和双向隔离](cards/T41-aliyun-agenticfs.md) | 离线 | `T40` | — |
| [T35 按版本发布环境，缺少证明时拒绝绑定](cards/T35-runtime-suite.md) | 主线 | `T02`，先做隔离档 | 038–045 |
| [T36 控制面领单，节点断电也能按原申请收尾](cards/T36-node-ownership.md) | 主线 | `T35`、`T31` | 091、097、099–108、134、165–166 |
| [T37 确认整版工作区后才能切换和恢复](cards/T37-workspace-checkpoint.md) | 主线 | `T36` | 109–117 |
| [T38 按原生号恢复 Codex 与 DSH 并核实有效上下文](cards/T38-harness-resume.md) | 主线 | `T37`、`T21` | — |
| [T17 Fast 跨节点运行与 E3、E4 独立签收](cards/T17-opensandbox-fast-and-recovery.md) | 实机 | `T38`、`T39` | — |
| [T42 用可控时钟验证短留、追问与到期竞争](cards/T42-aliyun-custody.md) | 离线 | `T41`、`T37` | — |
| [T19 阿里云 E1、E2 分别实联、销毁恢复与放行](cards/T19-deferred-aliyun-sandbox.md) | 待实联 | `T38`、`T42` | — |

### 发布、对话与运营

| 任务与可观察结果 | 阶段 | 直接前置 | DB03 主责编号 |
|---|---|---|---|
| [T25 同一助手并行起稿并维护独立测试集](cards/T25-agent-drafts.md) | 主线 | `T04`、`T06`、`T35` | 057、072 |
| [T10 隔离试跑、冻结候选和多版发布](cards/T10-agent-multiversion-and-gates.md) | 主线 | `T25`、`T38`，实发另需 T17 或 T19 | 055、058–060 |
| [T11 来源授权与目标空间接收分开生效](cards/T11-cross-space-and-version-routing.md) | 主线 | `T10` | — |
| [T26 多版投放、百人试点与选版冲突](cards/T26-version-routing.md) | 主线 | `T11` | 062 |
| [T12 正式提问只建一笔任务并按原绑定执行](cards/T12-chat-jobs-sse-and-intake.md) | 主线 | `T26` | 067、085–088、090、092–093、095、123、135、137–138、163 |
| [T27 断线补读事件与正文，撤权立即截断](cards/T27-events-and-streaming.md) | 主线 | `T12` | 118–122、124–125、164 |
| [T13 A 委托 B 时控制权限、循环和子运行](cards/T13-collaboration-and-a2a.md) | 主线 | `T24`、`T27` | 061、096、098 |
| [T29 区分 A2A 入站任务与纯出站委托](cards/T29-a2a.md) | 主线 | `T13` | 071、089 |
| [T14 数字员工试岗、人工记忆与事项交接](cards/T14-digital-staff-lifecycle.md) | 主线 | `T24` | 075、126–131 |
| [T30 岗位计划、业务事件与限时委托](cards/T30-staff-triggers.md) | 主线 | `T14` | 132–133 |
| [T15 按行核验答案并将错误转成复测](cards/T15-quality-billing-audit-and-recovery.md) | 主线 | `T27` | 148–152 |
| [T48 从告警追到原单，按现权交接和提醒](cards/T48-governance-and-notices.md) | 主线 | `T24`、`T27` | 073–074、153–154、156–159、174–181 |
| [T33 保全、到期清理与同安装恢复演练](cards/T33-retention-and-restore.md) | 主线 | `T48` | 182–187 |
| [T28 13 份原件分批备齐后一次确认](cards/T28-intake.md) | 条件 | `T12` | 139–141 |
| [T16 网页私有预览、空间发布与访客只读查询](cards/T16-personal-web-and-ai-dashboard.md) | 条件 | `T12`、`T08` | 142–145 |
| [T34 隔离编辑看板，旧版另存新稿](cards/T34-site-ai-edit.md) | 条件 | `T16`，另需 T17 或 T19 的编辑隔离证明 | — |

### 安装签收与第二后端

| 任务与可观察结果 | 阶段 | 直接前置 | DB03 主责编号 |
|---|---|---|---|
| [T43 用一个 Java 安装完成端到端签收](cards/T43-java-release.md) | 验收 | `T03`、`T05`、`T15`、`T17`、`T20`、`T22`、`T23`、`T29`、`T30`、`T33` | — |
| [T44 Hono 独立空库、登录与业务空间](cards/T44-hono-install.md) | Hono | `T43` | — |
| [T45 Hono 资源配置、试跑与多版发布](cards/T45-hono-resources.md) | Hono | `T44` | — |
| [T46 Hono 执行对话、等待续办与协作](cards/T46-hono-execution.md) | Hono | `T45` | — |
| [T47 Hono 岗位、质量、治理与恢复](cards/T47-hono-operations.md) | Hono | `T46` | — |
| [T18 Java 与 Hono 独立安装的最终对照验收](cards/T18-hono-backend-and-full-e2e.md) | Hono | `T47` | — |

<a id="acceptance"></a>

## 分域验收

前四册的 **442 个场景编号** 和 **26 个交叉分支** 沿用原编号。第五册另增 **27 个场景**，合计 **469 个场景编号**。分支附在原场景下，实跑数量以同版测试记录为准。每张卡的“关联验收”可直达第一条对应场景。

| 入口 | 对照内容 | 交付时核哪一笔事实 |
|---|---|---|
| [01　安装、身份、空间与资源](01-identity-and-space.md) | [BA01–64](01-identity-and-space.md#ba) · [EA01–78](01-identity-and-space.md#ea) | 同一安装和操作者从准入、撤权到资源访问 |
| [02　独立网关与受控写入](02-mcp-gateway-and-reuse.md) | [AC01–136](02-mcp-gateway-and-reuse.md#ac) · [MC01–48](02-mcp-gateway-and-reuse.md#mc) | 入口授权、目标票据、外发、业务原单与交付分开核 |
| [03　多版本、共享、对话与治理](03-agent-versions-and-sharing.md) | [MV01–20](03-agent-versions-and-sharing.md#mv) · [X01–24](03-agent-versions-and-sharing.md#x) · [G01–16](03-agent-versions-and-sharing.md#g) · [八组交叉分支](03-agent-versions-and-sharing.md#cross) | 原版、原使用关系、原提交与原接收人，跨版本也不得拼权 |
| [04　执行环境、阿里云与 Fast](04-sandbox-and-recovery.md) | [SB01–12 归属](04-sandbox-and-recovery.md#sb) · [SA01–56](04-sandbox-and-recovery.md#sa) | 同一申请、双租约、工作区版本、原生会话、清理与费用 |
| [05　对象化与 AI 辅助创建](05-ai-creation-and-data-access.md) | [AI01–AI27](05-ai-creation-and-data-access.md#ai01) · [匹配评测](05-ai-creation-and-data-access.md#quality) | 迁移、接入、检索、起稿、冻结、试跑与受信恢复见[逐项记录](本轮本地验收.md#cases)。业务盲评和真实现场仍待验。 |

<a id="rules"></a>

## 交付规则

- 从仓库根目录读 [AGENTS.md](../AGENTS.md)、[跨端红线](../.agents/rules/invariants.md)、[目录规范](../.agents/rules/directories.md)及涉及端的规范。执行卡内命令并补齐该端要求。禁止从本地直接 `git push`。卡内尚不存在的文件、接口或字段属于交付目标。先对照现行入口，必要时补齐契约与测试，再按目录规范落地。
- [数据库主清单](../docs/设计/评审稿/分阶段实施清单.md#early)决定前置结构和开关。首个实际使用者随卡递归带齐已审父项，向主责卡交接同一份迁移和样例。T31 的合成计量、T36 的最小提交不提前开放正式对话。标为禁用的结构只做负例。不得靠空表、假外键或隐式双写解开依赖。
- T50–T76 的新增验证须被实际测试命令发现并出现在该次报告。以前的安装、产物和样本只作历史参照。大样本评测与现场验收分别列明执行条件，未跑不签。
- 公共契约先补同一组正反例，所有调用方与服务端同批切换，连同无用入口和夹具一起清理。界面按同一场景核权限、深链、加载、失败与恢复，禁用控件用可触达的 Tooltip 说明原因和恢复条件，必要时由外层承载。有 UI 参考时附同状态的左右对比图，左为参考，右为实现。
- 在交付记录中列出新增测试名和实跑命令，按“编号、版本与开关、输入与原号、预期、实得、证据、未验原因及复验条件”交接。样本、模拟、实机分别记账。记录不含凭据、原文和个人数据。签收只覆盖实测的安装、方言、组合与能力，条件未开不记通过。

| 容易同时改动的位置 | 合入规则 |
|---|---|
| `spec/control/`、`ControlServer.java`、`bootstrap/platform.ts` | T00 确立装配入口。各卡按域交付契约和迁移，串行登记版本、路由与摘要，每次重开验证 |
| 工作台路由、菜单、公共状态 | T03 维护导航与深链。业务卡交付领域页及权限样例，按入口逐个注册，回归直接访问与刷新 |
| `RuntimeLease`、`runtime/leases.ts`、节点回执日志与工作区头 | T36 负责领取和租约，T37 接保存，T38 接原生恢复。厂商卡只在执行包内适配，合入复跑丢响应、换代与旧写拒绝 |
| `services/gateway`、门户与工作台确认 | T07 定入口，T08 定票据，T23 与 T09 分别交并发和业务原单，T24 只接工作台。共享写入点串行合入，复跑原单与撤权 |
