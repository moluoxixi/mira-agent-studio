# 03　多版本、共享、协作与治理

[返回总览](README.md) · [交付规则](README.md#rules) · [设计和任务评审](../docs/设计/方案多维度审核报告.md#delivery-review)

[多版本 MV](#mv) · [跨空间 X](#x) · [治理 G](#g) · [八组交叉验收](#cross) · [数据库判据](../docs/设计/评审稿/数据库验收场景.md#multi-version)

**派单。** 原 T10 和 T11 分成起稿 [T25](cards/T25-agent-drafts.md)、发布 [T10](cards/T10-agent-multiversion-and-gates.md)、两侧授权 [T11](cards/T11-cross-space-and-version-routing.md)、选择投放 [T26](cards/T26-version-routing.md)。原 T12 分为 [T12](cards/T12-chat-jobs-sse-and-intake.md)、[T27](cards/T27-events-and-streaming.md) 和条件开启的 [T28](cards/T28-intake.md)。协作与外部委托分给 [T13](cards/T13-collaboration-and-a2a.md)、[T29](cards/T29-a2a.md)，岗位和排程分给 [T14](cards/T14-digital-staff-lifecycle.md)、[T30](cards/T30-staff-triggers.md)。原 T15 按预算、审计、质量、交接、保全分给 [T31](cards/T31-budget-settlement.md)、[T32](cards/T32-audit-and-witness.md)、[T15](cards/T15-quality-billing-audit-and-recovery.md)、[T48](cards/T48-governance-and-notices.md)、[T33](cards/T33-retention-and-restore.md)。网页和 AI 编辑分别见 [T16](cards/T16-personal-web-and-ai-dashboard.md)、[T34](cards/T34-site-ai-edit.md)。

**共同样本。** 跟随[跨模块调用链](../docs/设计/技术设计/21-跨模块调用链/README.md#跨空间库存助手的一次完整办理)和[页面走查](../docs/设计/交互设计/13-业务全流程/README.md#06-同一库存助手在三个空间长期并行)。商品中心的库存助手 A 向门店投放 v1、区域 v2、仓储 v3，区域以 v2 为基线试点 v4。小周有门店出库权、区域成本只读权和个人 v2，小林仅有个人直授。门店能查上海库存，不能看杭州成本。独立仓初值 Q ≥ 4，每笔 1 箱。

**取证。** 每例先跑成功对照，复位后只改指定条件。原版共享不含子助手，委托样本另加 A v1 → B v2。记录选择、实际授权、提交、业务发生、投递、仓储台账、交付与结算各自的编号和增量。审批通过、仓储执行成功、回答完成和用户收到结果分别判断。下列 60 项为验收设计，索引依据见[18 项决议](../docs/设计/方案多维度审核报告.md#decisions)。

<a id="mv"></a>

## MV01–20　多稿、多版与办理

| 场景 | 操作 | 判定与证据 | 主责 |
|---|---|---|---|
| MV01 | <a id="mv01"></a>从 v1、v3 各起一稿，两窗口并改第一稿同一修订 | 两稿独立，同一修订仅一方提交，另一方可见冲突且不覆盖 | [T25](cards/T25-agent-drafts.md) |
| MV02 | <a id="mv02"></a>同一助手在三个空间分别投放，改变门店默认 | 只有门店新请求变化，原任务和另两处不动 | [T26](cards/T26-version-routing.md) |
| MV03 | <a id="mv03"></a>小周手选门店，小林打开同一入口 | 前者固定 v1 并显示实际用途与付款差异，后者看不到隐藏版本及数量 | [T26](cards/T26-version-routing.md) |
| MV04 | <a id="mv04"></a>区域试点加第 100、101 人，再加岗位和第二组 | 按自然人去重。第一百人可验双资格，后三种拒绝，不改原组 | [T26](cards/T26-version-routing.md) |
| MV05 | <a id="mv05"></a>试点期分别撤一人的基线和撤整份投放 | 个人失效与整组暂停分开，个人 v2 不顶替区域基线 | [T26](cards/T26-version-routing.md) |
| MV06 | <a id="mv06"></a>预留 v5、v6，先发 v6 后发 v5。取消另一个预留再发布 | 按分配号、实际发布与生效时间分别展示，空号不复用，默认不随最大发布号变化 | [T10](cards/T10-agent-multiversion-and-gates.md) |
| MV07 | <a id="mv07"></a>先切回旧默认，再按旧配置回滚 | 前者只增选择修订，后者走新候选、新版本和现权复核 | [T10](cards/T10-agent-multiversion-and-gates.md)、[T26](cards/T26-version-routing.md) |
| MV08 | <a id="mv08"></a>分别停一处投放、撤整版和撤必需依赖 | 只阻断命中的使用关系，冻结步骤与交付分别留证。其他合格投放可继续 | [T11](cards/T11-cross-space-and-version-routing.md)、[T26](cards/T26-version-routing.md) |
| MV09 | <a id="mv09"></a>在委托样本中只新增 B v3 | A v1 仍调用 B v2，依赖和返回范围原样，v3 调用数为零 | [T13](cards/T13-collaboration-and-a2a.md) |
| MV10 | <a id="mv10"></a>B 等待补件后恢复，再使必需依赖失效 | 原委托仅续一次，等待无实例。失效时停止，不自动选新版或忽略必需步骤 | [T13](cards/T13-collaboration-and-a2a.md)、[T24](cards/T24-task-confirm-and-resume.md) |
| MV11 | <a id="mv11"></a>切换岗位绑定后重投相同计划时段 | 按已核切换点只受理一次，旧任务不换版 | [T30](cards/T30-staff-triggers.md) |
| MV12 | <a id="mv12"></a>仓储已受理旧版出库但丢响应。换版换提交号，重提[同一业务发生](../docs/设计/MCP统一授权网关.md#occurrence) | 新任务只按现权关联原号。合计一个 160 原号、一次写投递、一次仓储实收，最多扣 1 箱。另按 [MC42](02-mcp-gateway-and-reuse.md#mc42) 验跨客户端竞争 | [T09](cards/T09-controlled-writes-and-receipts.md)、[T12](cards/T12-chat-jobs-sse-and-intake.md)、[T24](cards/T24-task-confirm-and-resume.md) |
| MV13 | <a id="mv13"></a>在旧会话选择新版本，另试继续原版 | 换版另建会话，不继承原生号、工作区写权、旧确认和票据。原会话按原资格续办 | [T12](cards/T12-chat-jobs-sse-and-intake.md)、[T38](cards/T38-harness-resume.md) |
| MV14 | <a id="mv14"></a>更改题目、候选配置或交付方式，借另一助手同号证据发布 | 旧证明不适用，无可执行投放。精确匹配且审核通过才发布一次 | [T10](cards/T10-agent-multiversion-and-gates.md) |
| MV15 | <a id="mv15"></a>还原撤版前的备份，随后补入独立截止记录 | 恢复默认封写。撤版、删除、在途原号与费用均追平后只放行获准范围 | [T33](cards/T33-retention-and-restore.md) |
| MV16 | <a id="mv16"></a>两名管理员并发切默认，审批人在提交前失权 | 同范围同一时点最多一个默认，过期修订与失权审核均不生效 | [T26](cards/T26-version-routing.md) |
| MV17 | <a id="mv17"></a>审批时停新增，另在发件前令批准过期 | 仅已核准且在截止内的原事项可续。过期零新发，可能已发只查原单 | [T24](cards/T24-task-confirm-and-resume.md) |
| MV18 | <a id="mv18"></a>旧版退出时有一笔未决及一份保全，再回送迟报 | 保留核单、结算与保全，迟报只补原事实，旧版不重新投放 | [T33](cards/T33-retention-and-restore.md)、[T48](cards/T48-governance-and-notices.md) |
| MV19 | <a id="mv19"></a>组合测试开关、无题、全选填与显式必过，另测无生产权试跑 | 未达本稿门槛不能发布。可免测时如实显示未验证，试跑不授生产权 | [T10](cards/T10-agent-multiversion-and-gates.md) |
| MV20 | <a id="mv20"></a>v1、v2 竞争最后一份额度，比较不同题集质量 | 共享总限额不超，按实际版计费。不可比或不足样本不得据此推广 | [T31](cards/T31-budget-settlement.md)、[T15](cards/T15-quality-billing-audit-and-recovery.md) |

<a id="x"></a>

## X01–24　主体、使用关系与交付

| 场景 | 操作 | 判定与证据 | 主责 |
|---|---|---|---|
| X01 | <a id="x01"></a>小林无门店成员关系，只接个人直授 | 只见封装用途，不增加成员、管理权、源码或工具直调权 | [T11](cards/T11-cross-space-and-version-routing.md) |
| X02 | <a id="x02"></a>向门店共享，分别缺接收、成员、现行来源之一 | 三项齐备才可用。缺一均拒绝，不自动改走个人路径 | [T11](cards/T11-cross-space-and-version-routing.md) |
| X03 | <a id="x03"></a>商品中心拥有，门店使用，区域赞助，指定他人收件 | 依据分别留存。无付款许可不新增付费调用，无收件权不披露 | [T31](cards/T31-budget-settlement.md)、[T11](cards/T11-cross-space-and-version-routing.md) |
| X04 | <a id="x04"></a>同一个人把区域成本字段和门店写动作放到一笔请求 | 无完整路径即拒绝，目标接收数为零 | [T11](cards/T11-cross-space-and-version-routing.md)、[T07](cards/T07-mcp-gateway-dual-entry.md) |
| X05 | <a id="x05"></a>知识源让越权文档排名第一，再查询上海库存 | 按范围过滤后取前若干条，返回正文、引用和统计均不含杭州成本 | [T05](cards/T05-knowledge-single-source.md) |
| X06 | <a id="x06"></a>生成含两来源的摘要，再撤一个来源 | 能分离的只交允许部分，不能分离的整份隔离，导出和检索同限 | [T12](cards/T12-chat-jobs-sse-and-intake.md)、[T15](cards/T15-quality-billing-audit-and-recovery.md) |
| X07 | <a id="x07"></a>离开后重新加入同名空间，续办旧任务 | 新成员代次不接回旧依据，历史访问另判 | [T02](cards/T02-business-spaces-and-sp1.md)、[T11](cards/T11-cross-space-and-version-routing.md) |
| X08 | <a id="x08"></a>给管理员维护权，再尝试自行派工并读取结果 | 维护权不产生岗位资格、派工或阅读权 | [T14](cards/T14-digital-staff-lifecycle.md) |
| X09 | <a id="x09"></a>申请人与复核人用同一自然人的不同账号，另设有利益冲突的代理 | 拒绝自审与代审，换合格独立复核人才生效 | [T10](cards/T10-agent-multiversion-and-gates.md)、[T11](cards/T11-cross-space-and-version-routing.md) |
| X10 | <a id="x10"></a>从两条独立来源各授同一能力，撤其中之一 | 未撤来源可支持合格新请求，在途步骤不换依据 | [T11](cards/T11-cross-space-and-version-routing.md) |
| X11 | <a id="x11"></a>只在无子助手的共享样本中收窄仓储工具对门店的许可 | 原先合格投放受阻，门店调用为零，仓储自用不变。子运行始终为零 | [T07](cards/T07-mcp-gateway-dual-entry.md)、[T11](cards/T11-cross-space-and-version-routing.md) |
| X12 | <a id="x12"></a>只在委托样本加 B v2 → A 的另一版回边 | 按稳定助手身份识别环，拒绝启用该依赖，新增子投递与数据披露为零 | [T13](cards/T13-collaboration-and-a2a.md) |
| X13 | <a id="x13"></a>先授引用再单授复制，撤来源后核两类对象 | 引用不暴露可编辑正文。许可副本另有身份和处置义务，不携带未授权文件 | [T22](cards/T22-asset-delivery.md) |
| X14 | <a id="x14"></a>只给候选隔离试跑权，再补来源批准 | 可取本候选的隔离证明，真实投放仍须逐项生产许可和接收 | [T10](cards/T10-agent-multiversion-and-gates.md) |
| X15 | <a id="x15"></a>门店接收后本地取消，再由来源方尝试单方恢复 | 本地状态不变。普通用户只见允许动作，管理员可查受阻原因 | [T11](cards/T11-cross-space-and-version-routing.md) |
| X16 | <a id="x16"></a>不同时段各满足一半授权，另给适用禁令 | 核同一时点完整路径，禁令优先。越界不建任务 | [T11](cards/T11-cross-space-and-version-routing.md)、[T26](cards/T26-version-routing.md) |
| X17 | <a id="x17"></a>同版有候选路径但付款或处理方不同 | 先选关系，机器入口缺明确选择返回冲突，不自动合并 | [T26](cards/T26-version-routing.md) |
| X18 | <a id="x18"></a>补件在截止前后各送一次，重复消费同一等待修订 | 只在有效期内按原件受理一次，无权补件不延长原截止 | [T24](cards/T24-task-confirm-and-resume.md) |
| X19 | <a id="x19"></a>给岗位派工资格但不派工，再签一份限时授权 | 无实际派工不执行，到期停止新增，不继承操作者个人权限 | [T14](cards/T14-digital-staff-lifecycle.md)、[T30](cards/T30-staff-triggers.md) |
| X20 | <a id="x20"></a>管理员未经目标批准将人员加试点，另试改变已派任务版本 | 试点拒绝。原任务仍锁定获准版本和人员 | [T26](cards/T26-version-routing.md)、[T30](cards/T30-staff-triggers.md) |
| X21 | <a id="x21"></a>检索完成后、发送模型前撤来源资格 | 受限输入零新增发送，已有材料按谱系隔离 | [T05](cards/T05-knowledge-single-source.md)、[T21](cards/T21-model-probe.md) |
| X22 | <a id="x22"></a>执行中撤权，随后切换节点、重连事件流 | 旧写入被拒，停止控制、执行和交付分别可证。恢复不得沿用旧权 | [T27](cards/T27-events-and-streaming.md)、[T36](cards/T36-node-ownership.md) |
| X23 | <a id="x23"></a>完成业务后更换接收人，另让运维取正文 | 原业务事实保留。新收件人单核授权，运维只见获准关联摘要 | [T48](cards/T48-governance-and-notices.md) |
| X24 | <a id="x24"></a>向外部协作目标更换地址、契约或处理区域 | 未经批准零发送。入站另核无后继目标，出站不得创建本地受托助手 | [T29](cards/T29-a2a.md) |

<a id="g"></a>

## G01–16　治理、外发、恢复与费用

| 场景 | 操作 | 判定与证据 | 主责 |
|---|---|---|---|
| G01 | <a id="g01"></a>交接负责人再转移整个助手，另试只移单版 | 负责人变更不改权属。整体转移后只有一个当前归属，单版移交拒绝 | [T11](cards/T11-cross-space-and-version-routing.md)、[T48](cards/T48-governance-and-notices.md) |
| G02 | <a id="g02"></a>同一笔任务分别停止新增和立即撤权 | 前者仅按获准原步骤收尾，后者立即按范围封锁，记录各处停止时间 | [T24](cards/T24-task-confirm-and-resume.md)、[T48](cards/T48-governance-and-notices.md) |
| G03 | <a id="g03"></a>岗位停用时仍有在办、记忆和待执行计划 | 新派工和触发停止，授权人接手原事项。无权者不能读记忆 | [T14](cards/T14-digital-staff-lifecycle.md)、[T30](cards/T30-staff-triggers.md) |
| G04 | <a id="g04"></a>在最终许可消费前、消费后未发与可能已发时分别撤权 | 分别查许可消费、网关发送记录和企业原号。确证未发零投递，可能已发先冻结核单 | [T23](cards/T23-credential-concurrency.md)、[T24](cards/T24-task-confirm-and-resume.md) |
| G05 | <a id="g05"></a>停 Mira，分别用读屏自身和有委托的门户申请出库 | 读屏拒绝。门户只按获准用户与工具发一笔，G 有独立决定，Mira 无任务 | [T07](cards/T07-mcp-gateway-dual-entry.md)、[T09](cards/T09-controlled-writes-and-receipts.md) |
| G06 | <a id="g06"></a>网关已发丢回包，仓储先批后执行，重复投回执 | 用网关原号和企业单号核对，批准时库存 Q，成功 Q−1，重复通知不再扣减 | [T09](cards/T09-controlled-writes-and-receipts.md)、[T24](cards/T24-task-confirm-and-resume.md) |
| G07 | <a id="g07"></a>仓储已成功，回答中断且接收者离职 | 业务成功、回答中断、交付受阻可分别查证。补结案无新模型调用、外发或受限通知 | [T24](cards/T24-task-confirm-and-resume.md)、[T48](cards/T48-governance-and-notices.md) |
| G08 | <a id="g08"></a>改变模型处理方或给定不许外发的知识片段 | 仅获批处理方能接收最小材料，不相容时零新增模型请求 | [T21](cards/T21-model-probe.md)、[T05](cards/T05-knowledge-single-source.md) |
| G09 | <a id="g09"></a>派生表格混合个人与门店数据，按行复核后导出 | 来源及可见性逐行可追，不可分离的推论、行和统计一并隔离 | [T15](cards/T15-quality-billing-audit-and-recovery.md) |
| G10 | <a id="g10"></a>确认、补件、审批期间重启，晚到事件倒序重送 | 同一等待修订只消费一次。缺件不越过，等待无可写实例 | [T24](cards/T24-task-confirm-and-resume.md)、[T28](cards/T28-intake.md) |
| G11 | <a id="g11"></a>释放请求已发而回执缺失，清理晚到两次 | 未证实前仍占用。只有一份释放结算，补结果不拉起新实例 | [T36](cards/T36-node-ownership.md)、[T31](cards/T31-budget-settlement.md) |
| G12 | <a id="g12"></a>从受限告警追查提交、执行、企业原单和交付 | 按角色看关联号和摘要，缺事实显示待核，历史导出不得泄露正文或凭据 | [T48](cards/T48-governance-and-notices.md) |
| G13 | <a id="g13"></a>受信备份落后于撤权和企业回执，另缺独立见证 | 缺证只读隔离。追平前不得重新发件或将旧任务当作未办 | [T33](cards/T33-retention-and-restore.md) |
| G14 | <a id="g14"></a>删除到期工作区，另设一份保全和未核外部副本 | 分别记录清理、保全、待处置。释放算力不能证明数据已删除 | [T33](cards/T33-retention-and-restore.md)、[T37](cards/T37-workspace-checkpoint.md) |
| G15 | <a id="g15"></a>切换版本后回退部署，尝试读更高版本历史或跨租户副本 | 不认识的新事实保留且阻断相关写入。其他租户无法读取，旧资格不复活 | [T00](cards/T00-db03-install.md)、[T33](cards/T33-retention-and-restore.md) |
| G16 | <a id="g16"></a>同一版混合试点与正式流量，迟报成本并尝试小样本比较 | 实际归属及价格可回查，更正只补差。按可比样本和批准阈值判定，缺证不推广 | [T31](cards/T31-budget-settlement.md)、[T15](cards/T15-quality-billing-audit-and-recovery.md)、[T43](cards/T43-java-release.md) |

<a id="cross"></a>

## 八组交叉验收

26 个分支归入上方场景。每一分支都对照[交互走查](../docs/设计/交互设计/13-业务全流程/README.md#按同一笔事实走查八组变化)和[数据库断言](../docs/设计/评审稿/数据库验收场景.md#cross-eight)，互换两次提交的先后顺序并重放一次。截止取前一刻、恰好截止和之后，截止时已失效。

| 分支 | 只改变这一项 | 原场景与应看到的结果 |
|---|---|---|
| 1a | <a id="1a"></a>冻结上限内补齐来源及接收 | X02 · 投放可新增，内容摘要不变 |
| 1b | <a id="1b"></a>分别超出仓库、写动作、处理方上限 | X11 · 需新候选和消费版，原版零越界发件 |
| 1c | <a id="1c"></a>试点转正式 | MV05 · 复核正式资格，不继承试点授权 |
| 2a | <a id="2a"></a>同版改付款人或披露责任 | X17 · 未选前不受理 |
| 2b | <a id="2b"></a>等价路径具备获准顺序 | MV03 · 显式选择优先，允许自动时再核试点、默认、唯一正式版 |
| 2c | <a id="2c"></a>分别换默认、显式改版、撤读权，再以相同提交号重放 | MV12 · 依次为回原任务号、异文冲突、不披露。区别于另用提交号重提同一业务 |
| 2d | <a id="2d"></a>仅刷新证明，再换投放修订 | MV16 · 前者不换版，后者不自动改默认和基线，须同时获准 |
| 3a | <a id="3a"></a>两条依据仅一条中断 | X10 · 按原步骤连续性保留可用交集，不替换路径 |
| 3b | <a id="3b"></a>个人失权、基线撤回分别做 | MV05 · 前者只停本人，后者整组停 |
| 3c | <a id="3c"></a>禁令覆盖单版、集合、含未来版本 | X16 · 回滚新号也重核，解除不自动恢复 |
| 4a | <a id="4a"></a>09:59 受理，10:00 停新增，10:05 补件 | X18 · 仅原事项续办，10:15 仓储权截止，11:00 总收尾截止 |
| 4b | <a id="4b"></a>父先受理，子在截止后才申请 | MV10 · 子不创建，代查、直调、结论再用各自验权 |
| 4c | <a id="4c"></a>在 10:03 撤权后于 10:05 补件 | G02 · 受影响步骤立即停止，已发只按独立资格核单 |
| 5a | <a id="5a"></a>换版本和渠道重提同一发生 | MV12 · 首次发出前归并到同一原号 |
| 5b | <a id="5b"></a>计划与对话并发首发，唯一决定暂缺 | G06 · 决定不明零新发，补明后只有一笔 |
| 5c | <a id="5c"></a>两个企业认可的独立发生，内容相同 | MV12 · 两原号、各自结算，不能按内容合并 |
| 5d | <a id="5d"></a>漏跑多期、主动暂停、修订变更 | MV11 · 仅获准且连续的最近合格期可补，暂停不补，跨修订先核 |
| 6a | <a id="6a"></a>历史资料用于再派工、复测 | X06 · 先核用途、处理方及收件人再筛选截取 |
| 6b | <a id="6b"></a>允许复制模板但无单项文件许可 | X13 · 新身份不带受限正文或文件，两侧差异分别验权 |
| 6c | <a id="6c"></a>发布后换接收人 | X23 · 通知、记忆和文件均重核，不可分离则整份隔离 |
| 7a | <a id="7a"></a>同一自然人用第二身份审批 | X09 · 受益与复核冲突仍被拒，发布不授目标默认权 |
| 7b | <a id="7b"></a>先换负责人，再整体移交 | G01 · 权属只变一次，旧投放和派工不继续，历史原单不改 |
| 7c | <a id="7c"></a>移交时无人接任 | G03 · 事项待认领，不新增操作权 |
| 8a | <a id="8a"></a>发件前、已发未知时分别撤赞助 | X03 · 未发释放，未知保留原占用，迟报补差 |
| 8b | <a id="8b"></a>单撤赞助或单撤交付 | G07 · 独立阅读权另判，撤交付后无新增披露 |
| 8c | <a id="8c"></a>通过相邻过滤条件、通知及导出反推人数 | G16 · 返回受限汇总并抑制可反推的明细 |
