# OIDC 与业务授权交付任务

[授权方案](../docs/设计/OIDC与业务Token适配.md) · [独立权限产品](../docs/设计/统一权限系统与接入契约.md#provider) · [网关](../docs/设计/MCP统一授权网关.md) · [数据](../docs/设计/评审稿/企业接入数据库设计.md#credentials) · [验收](authorization-acceptance.md) · [任务总览](README.md)

**18 项任务。** AZ01–AZ10 已有实现与本机联验，本轮 [AZ11–AZ18](#reuse-work) 为设计待实施。 [部署与重现](../docs/授权部署与联验.md) · [实际覆盖与剩余工作](authorization-evidence.md)。 AZ 是现有 BE、IX、MG 的授权细分，复用同一成果，原 60 项、追加 24 项、[工具与复用 32 项](authorization-acceptance.md#reuse-cases)和[生命周期 20 项](authorization-acceptance.md#continuity-cases)共 136 项。表中编号为主责，开发前置与跨模块联验分开。两套完整后端 Java（J）、NestJS（N）使用同一原工作台。独立网关 G 和统一权限产品各自发行，无须为两种后端重复开发。企业可沿用已有服务。独立权限产品交付必须包含 OIDC 能力，现场是否部署由企业选定。

<a id="steps"></a>

## 从不增加企业接口的一次库存查询开始

| 编号、负责方与原任务 | 开发前置 | 可演示的交付与拒绝条件 | 验收 |
| --- | --- | --- | --- |
| AZ01 · 接入契约、G、库存项目，IX01、MG01 | 无 | 隔离库验证已保管读票、授权码与 S256 两条路径均可关闭企业专用 I6。固定登录、MCP、W 三份能力结论与失败样本。错受众、错持有端不发送 | [AC01–06](authorization-acceptance.md#contract)、[AC61](authorization-acceptance.md#capabilities) |
| AZ02 · J、N、原工作台，IX02、BE03 | AZ01 | 两端分别完成登录、回调、准入、退出和恢复入口，持久化 195、196 与 003，按设备、应用和签发者撤销，提供本端当前资格核验。禁止登录预取，错租户、过期与重复码不建会话。可用既有企业 OIDC 验证 | [AC07–12](authorization-acceptance.md#login) |
| AZ03 · G、原管理页，MG03、MG05、MG07 | AZ01 | 固定 200–202 客户端、历史映射与单路由多模式政策，登记五类包。试连出示主体链与独占能力，发布校验冲突和双人复核。缺项、歧义或越权禁止生效。独立接口先行 | [AC13–18](authorization-acceptance.md#packages)、[AC65–66](authorization-acceptance.md#capabilities) |
| AZ04 · J、N、G，MG02、IX05、IX07 | AZ02、AZ03 | 接入 084、203 的交互与等待，原安装处理本人、岗位、试跑、协作、取消及显式继续，落实交接后限定许可和发件前最终回验。回调、旧盘和已释放租约均不能执行 | [AC19–24](authorization-acceptance.md#internal)、[AC75–76](authorization-acceptance.md#handover) |
| AZ05 · G、门户，MG03、MG08 | AZ03 | 停 J/N 验受保护元数据、OAuth 2.1 安全要求、规范资源及 URL 补授权。验证原应用同意、下游委托证据、无键查询关联和取消。错链、错轮、无能力均不放行 | [AC25–30](authorization-acceptance.md#external)、[AC62、AC67–68](authorization-acceptance.md#capabilities)、[AC73](authorization-acceptance.md#handover) |
| AZ06 · G、受信保管方，MG04、MG05 | AZ03 | 读窗口、合并开关、刷新、首次领取与写凭据使用分别控制。用真实票代次证明跨实例独占和按域拒用。不能只验命中率或包装号。缺独占证明不得按默认方式写 | [AC31–36](authorization-acceptance.md#reuse)、[AC69–70](authorization-acceptance.md#handover) |
| AZ07 · 仓储、门户、G、J、N，MG04、MG08、IX06–07 | AZ04、AZ05、AZ06 | 用稳定主体及业务摘要找回原号。补齐 160–162、意图历史、独立受限核对、限定续办、审批和查单竞争。身份映射存疑不写，已发不重办。写复用须单独批准并逐笔验证 | [AC37–42](authorization-acceptance.md#write)、[AC63–64](authorization-acceptance.md#capabilities)、[AC74](authorization-acceptance.md#handover)、[AC77–80](authorization-acceptance.md#continuity) |
| AZ08 · 独立统一权限产品，IX09 | AZ01 | 交独立发行物、管理端、认证与签发、同意和退出，验证 12 项基础与 4 项协议职责或等效组件。独立装机接两个客户端，覆盖设备退出、身份找回、授权与刷新轮换、旧备份下游旧票阻断。切断 Mira 仍可工作 | [AC43–48](authorization-acceptance.md#provider)、[AC83–84](authorization-acceptance.md#continuity) |
| AZ09 · G、身份源、运维，IX08、MG09 | AZ07 | 注入拒票、保管丢失、双发件者、安装退出和跨域撤销延迟。核水位、时窗、单次发件和回退隔离。超界、权威失联继续或旧票复活均阻断 | [AC49–54](authorization-acceptance.md#recovery)、[AC71–72](authorization-acceptance.md#handover)、[AC81–82](authorization-acceptance.md#continuity) |
| AZ10 · 发布与双端验收，BE24、IX10、MG06 | AZ09。声明独立产品时另需 AZ08 | 汇集原 84 项的适用性、证据与未验分支。联验两端同版工作台、G 单独运行、已有企业服务和独立产品对应路径。对账迁移、失效、审计、负载及受控回退。未验证的包或部署路径不计通过 | [AC55–60](authorization-acceptance.md#release) |

<a id="reuse-work"></a>

## 本轮增量　AZ11–AZ18 · 工具开放与 Token 复用

**仅设计，均待实现。** 复用只有 A 按工具、C 按业务系统。工具开放、准入档、Agent 身份和取票方式独立。验收使用[32 项基础场景](authorization-acceptance.md#reuse-cases)和[20 项复审场景](authorization-acceptance.md#continuity-cases)，本表给出唯一主责。前置为所需能力，不要求先完成无关产品或旧版全量验收。AZ10 汇总原基线，AZ18 收齐本轮及受影响的原编号复验。

| 编号、主责与原任务 | 开发前置 | 能演示的结果与拒绝条件 | 新验收 |
| --- | --- | --- | --- |
| AZ11 · G 接入与仓储联验，AZ01、AZ03、MG01 | AZ01、AZ03 | 冻结工具资格、企业授权、真实凭据代次与调用依据。用 200、202、203 发布 A/C，独立变更一条路由后核相邻路由与共同契约。W 精确动作与合格通用票分样本。拒绝旧字段、不支持的契约和过期预览 | [AC85–AC88](authorization-acceptance.md#reuse-cases)、[AC119](authorization-acceptance.md#continuity-cases) |
| AZ12 · G 工具与原工作台，MG02、MG03 | AZ11、AZ02 | 独立发布 R1、R2，原工作台分权显示工具和系统接入。拆除旧开关、继续文案和运行分支。实现 084 有键读防重及 056 发送日额度。相同动作不同投影不串结果，跨日只争一次。J/N 共用管理契约，禁止自审与混改 | [AC89–AC92](authorization-acceptance.md#tool-cases)、[AC133–AC134](authorization-acceptance.md#continuity-cases) |
| AZ13 · G 凭据解析及适配包，AZ04–AZ06 | AZ11、AZ06 | G 统一判定 A、C 候选和实际声明。区分工具授权与业务委托，隔离用途、链、入口和凭据限制。核首用权威记录及命中截止。热票排队过期不发，未批通用票不可充当独占写。两端与门户分别交串行计数 | [AC93–AC96](authorization-acceptance.md#scope-cases)、[AC117–AC118、AC120、AC128](authorization-acceptance.md#continuity-cases) |
| AZ14 · G 并发获取，AZ06、MG05 | AZ12、AZ13 | 只合并已获准的独立低风险读获取。每人可退出，全退封闭、晚回不回填、429 有界退避。刷新族每代仅一方认领，区分占用、未知、撤权和缺同意。竞争不创建多余交互。首次领取、刷新请求与写证明不加入读获取 | [AC97–AC100](authorization-acceptance.md#coalesce-cases)、[AC121–AC124](authorization-acceptance.md#continuity-cases) |
| AZ15 · IAM 契约、J、N 与 G，IX01、MG02 | AZ11、AZ04、AZ05 | 由原安装按阶段去重 I2/I3，合并发件前相同取证并逐笔消费。I8 声明时效，可信策略缺失不跨请求命中。G 自省与 W 分开。门户入口换票、重连只在同一已证委托下关联，拒绝跨轮、跨应用和旧证明 | [AC101–AC104](authorization-acceptance.md#evidence-cases)、[AC125、AC127、AC132](authorization-acceptance.md#continuity-cases) |
| AZ16 · 身份源、G 与两端运维，IX08、MG05 | AZ12、AZ14、AZ15 | 三组入口对照相同业务结果，分别开关缓存、在途合并与证据复用。按验证方和物理端点记 HTTP、排队、峰值、P95/P99、撤权时延与失败。原审计页仅展示有权汇总。减业务量、漏核权、超预算不能算收益 | [AC105–AC108](authorization-acceptance.md#pressure-cases)、[AC126](authorization-acceptance.md#continuity-cases) |
| AZ17 · G 与独立仓储、门户及两端任务，AZ07、MG04、MG08 | AZ12、AZ13、AZ15、AZ07 | 从查库存、逐笔出库到审批、执行与查单。区分独占写和通用票首用。按目的过滤回执。核许可消费后切版、旧代封存、双环境协作及热缓存恢复。可能已发只核原单，已办不重发，失权不交付 | [AC109–AC112](authorization-acceptance.md#transaction-cases)、[AC131、AC135–AC136](authorization-acceptance.md#continuity-cases) |
| AZ18 · 数据升级与发行，AZ09、MG06、BE24 | AZ16、AZ17、AZ09 | 日常改配先验证无关项不影响就绪交互，再验受影响项切版、换轮及清理。旧安装另按[迁移契约](../docs/设计/评审稿/企业接入数据库设计.md#reuse-storage)盘点拒旧。按方言验证发布、恢复及回退，原前端两端单开和停机外部独验 | [AC113–AC116](authorization-acceptance.md#release-cases)、[AC129–AC130](authorization-acceptance.md#continuity-cases) |

**实施与联验顺序。** AZ11 先证明同一动作的两项工具可独立授权，验证改变某条路由时只失效相应凭据。冻结字段后 AZ12、AZ13、AZ15 满足各自前置即可并行。AZ13 可先用 G 的独立入口，跨工具实测等 AZ12。先跑按键防重与占额，再接凭据匹配。在 AZ12、AZ13 完成后 AZ14 协调并发。AZ17 另等 AZ15 和原单流程就绪，可与 AZ14 并行。AZ16 用两端和门户交付的同一套样本量化收益。AZ18 汇总并复跑原编号。独立权限产品组合另需 AZ08。

**共同文件与职责。** G 负责管理命令、两套修订、存储及审计字典，AZ11 先固定字段和拒绝样例。AZ12 维护工作台表单与工具目录，AZ16 补审计明细。AZ13 维护凭据匹配，AZ14 仅在其判定后协调同一获取。身份契约由 AZ15 维护，J/N 各自落本端取证，不能自建第二份业务 Token 缓存。仓储项目由 AZ17 维护企业验权样本与可核查单据。先验只读再开写，旧安装先离线盘点，不运行双套写入。

**跨任务交接。** AZ11 定风险与能力表达，AZ13 和 AZ17 共验实际票身份与权威起点。AZ14 与保管方交付刷新竞争结果，AZ15 把[繁忙、待核、不可用](../docs/设计/MCP统一授权网关.md#exchange-failure)分别映射到原工作台与门户，只有明确缺同意才进入交互。AZ12 交付 084、056 的受理与额度约束，AZ17 联接 065、160–162 的原号及发件代次。AZ18 用[已观察的反例](authorization-evidence.md#review-baseline)复验正常改配及存量升级，分别核 [DA 库侧断言](../docs/设计/评审稿/数据库验收场景.md)和应用结果。

**现场输入与回退。** 企业明确授权契约、支持的身份、单次与可复用票的证明、来源的撤销时限与时钟余量、是否允许通用票跨读写。缺证不启用相应优化。新发布失败保留上一份合法快照。运行中需收紧时由授权管理员以更高修订发布 A 并关闭缓存、合并、写复用与跨请求取证，逐笔写无法保证则停写。不得自动恢复旧分组、待领票或历史授权。

<a id="cleanup-work"></a>

## 补充复核后的修复与复验

两类程序问题已修复，原 12 个[补充样本](authorization-acceptance.md#cleanup-cases)已纳入自动化回归。下表记录交付条件，逐项结果和企业现场待验范围见[联验记录](authorization-evidence.md#targeted-checks)。

| 归属 | 交付条件 |
| --- | --- |
| 按轮清理 · AZ04、AZ06、AZ07 | 网关与保管方按原轮清除待领材料。内部和门户均验证重新确认、终态先到和迟到回调，旧轮零发件、无残留，另一有效等待保留。清理不改原审批、原号、回执或已发计量 |
| 故障恢复 · AZ09 | 在关闭已提交、清理未确认时中断进程。验证重启对账、保管方不可用、损坏密文、重复清理和空闲到期。状态不明保持隔离，不解密、不重新申领 |
| 异常分类 · AZ03、AZ05、AZ06 | 区分工具入参和保管、交换响应。保留入口挑战及补同意语义，检查拒绝原因和审计脱敏，缺绑定不发件、不回退。策略变更按原双人复核流程处理 |
| 交付复核 · AZ10 | 将补充样本纳入回归，按相同产品版本复验两端与独立门户，存档调用状态、材料数量和业务计数。核准代码、适配包摘要及策略版本后再更新验收结论 |

## AZ01–AZ10 的依赖、并行和切换

<a id="checks"></a>

| 验证时点 | 可独立确认的结果 | 仍依赖哪些共同验证 |
| --- | --- | --- |
| AZ01 最小验证 | 隔离服务与标准客户端验证合规读、无专用路径和错误拒绝。只为后续开发固定样本 | AC02 完整补授权须 AZ04 或 AZ05 对应入口。AC04 真实双目标须 AZ03。AC06、AC61 的工作台和入口分别等 AZ02、AZ03、AZ05，不在首批标全过 |
| AZ02、AZ03、AZ08 并行 | 两后端各自登录，G 独立管理，权限产品在无 Mira 环境服务两个应用 | AZ03 页面和 AC13 待 AZ02。AC65 的内外入口等 AZ04、AZ05。AC83–84 产品可先验，安装退出、G 与 W 阻断在 AZ09 后合验 |
| AZ04、AZ05、AZ06 并行 | 分别覆盖内部任务、外部门户及凭据保管，先验读和拒绝 | AC24、AC28、AC69、AC75 等跨模块分支在相应平台能力和 AZ07 写路径到位后合验。存储、审计、预算、回验和原单约束先于真实发件 |
| AZ07 → AZ09 → AZ10 | 先核受限查单与意图历史，再开合法写，最后做断电、撤权、迁移和两端差异复核 | 以 AC55–60 汇总原 AC01–84 的证据。AZ08 未交不能声明独立产品路径。尚未接通的企业模式、厂商实机或数据库方言逐项列待验 |


1. 先做 AZ01 的最小隔离验证，核实际企业票是否允许 G 使用。先用获准的读请求固定证据，不依赖管理 UI 或后续写路径。AZ02、AZ03 和 AZ08 可并行。AZ03 的管理页与 AZ02 在真实登录后合验，独立管理接口可先完成。
2. AZ04、AZ05 与 AZ06 先用确定的能力样本各自验，再合验。第一批身份和配置可以先交，首次受理真实业务前必须提早满足第二批 084、发送及适用的用量、预算依赖。AZ06 有跨入口的断言在两端入口到位后验证。先验读、再推动 AZ07。AZ08 可独立用标准客户端先验，随产品发行再与 AZ10 合验。
3. 共同文件按职责单方发布。接入组维护 IAM-2 语义及登录错误样本，G 维护策略版本、授权消息、发布约束和审计字典，J 与 N 各写本端映射，共用前端组维护原入口与提示，独立产品组维护提供方元数据与撤销行为。旧签发方改动和正式密钥不进契约样本。
4. 验证环境先登记新策略但不发业务，按相同请求比较可见性和拒绝结果。旧路径只读对比禁止产生第二次写或额外真实请求。切换时冻结旧写者、核撤销与原号、清临时凭据并分租户启用。按相同语义对照签发数、真实请求数、单据数、用量和泄漏扫描。确认旧路径零流量后移除。
5. 若复用异常先关闭缓存、合并和写复用，仅在独占与现权条件可证时继续同一批准包的逐次解析。若签发或权限不可证则关闭受影响动作，仅保留独立获准的原单核查。回退至重新批准且支持现行 A、C 结构的兼容版并增加代次，禁用静态密钥、老双请求头、借另一后端或把新单退回旧库。

**现场输入。** 由企业确认真实签发者、客户端和资源、权限与撤权上限、是否允许 G 保管或代表用户、稳定身份与原应用证明、回验时延预算、凭据独占与恢复隔离条件、可复用的最小范围及仓储防重、查单和确认能力。没有明确依据时不开共享、刷新或写复用。现有企业部署不等待新增专用接口或独立产品安装。授权专项、[网关 48 项](mcp-authorization.md#cases)、[企业 68 项](enterprise-acceptance.md)、[双端 64 项](backend-acceptance.md)及[恢复 56 项](sandbox-acceptance.md)分别登记，关联场景复用证据并注明范围。
