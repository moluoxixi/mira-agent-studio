# 14　审批与回执

[系统设计总入口](../../README.md)　/　[本卷目录](../README.md)　/　上一章 [13 数字员工](../13-数字员工/README.md)　/　下一章 [15 回答质量与数据核验](../15-回答质量与数据核验/README.md)　/　交互对应 [08 审批与业务回执](../../交互设计/08-审批与业务回执/README.md)

**企业办理规则。** 平台发布、提交意图、企业审批和实际执行各有依据。只有企业正式结果能证明业务是否办成。不导入旧版业务规则、审批人名单或回执，不将历史结论作为新授权。

**每次确认绑定的范围。** 记录实际自然人、代表关系、使用路径、Agent 版本、稳定业务步骤、目标、动作、完整参数摘要、接收方、费用约束与执行时限。送审、本人确认、企业批准和实际执行互不替代。需独立复核时按自然人排除自审，角色或账号切换不能绕过。资格变动或办理内容有实质变化时重核并重新确认。

**在途边界。** [原操作号与时限](../../平台演进方案.md#business-validity)贯穿所有投递。撤权、时限或抢占发生在发送前则阻断。若可能已发，先按原号核对，不凭新版本、其他授权或重复批准再发。已完成的业务保留事实，后续汇总和每个交付目标重新核权。

## 01　谁能作出哪种决定

![谁能作出哪种决定](01-五种决定与对象.svg)

| 决定 | 记录与责任方 | 不能替代 |
| --- | --- | --- |
| 发布 | 平台 `reviewId`。获准审核人按版本、受众和发布策略处理，需独立审核时回避本人申请 | 不授予用户业务数据权限 |
| 确认这次提交 | 发起人或已核准的责任人。有权者核对目的、数量、接收方、附件和内容摘要。首次请求或 `confirmationId` 留证 | 不指定企业审批人，不证明已提交 |
| 受理与审批 | 企业 `applicationId`。企业按身份、数据范围、限额和策略决定受理、审批或免审 | 已批准不等于已扣库存 |
| 实际执行 | 企业 `receiptId`。验证来源、原操作号、申请关联、执行结果和可读字段 | 不保证后续汇总、附件和交付已完成 |
| 交付与结束 | Mira 依据原任务、尝试、未完步骤和外部证据结案 | 不能改写企业单据或以模型文本代替回执 |

外部应用使用 MCP 的授权、资料发布和质量反馈另核对象。业务系统的权限和审批不可委托给助手、协作者或 Mira 管理员。

## 02　一次出库的提交与等待

![一次出库的提交与等待](02-带审批的业务步骤.svg)

### 一个原操作号，分别查平台进度和企业事实

`jobs.list` 与 `enterprise.todo` 均省略 `registration`。自定义工具的 87 字符标识在两份列表中都显示为“企业工具”，不从摘要推导工具配置。读取详情时须核登记对象、工具标识和授权一致。`ready` 只表示待发送。仅[原单的未发只读查询](../10-对话与任务/README.md#什么时候需要用户回来处理)可凭明确标记取消，待审写入和已发查单仍走原业务处理。

1. U 用获准助手查询库存，仓储按 U 可访问的仓库返回数据。确认“绿茶 2 箱”前展示来源、接收方、库存单位和影响。改仓库、数量或附件需重新确认。
2. Mira 核对动作、空间、资源、意图及委托，登记稳定步骤键。按企业认可的单据行与发生批次，或受信的首次业务意图，先核是否同一次办理。独立 G 在首次发件前唯一绑定 `operationId` 和摘要，核对目标、交易证明与本次使用许可后代发。重复同键同文仅按权读原状态，异文冲突。换实例、换版、换计划或改入口均不另办同一笔。申请号未回也查原号，同一发生异文先停。另一次同文采购必须有独立发生依据和新确认。
3. 仓储受理后由企业决定免审或交 V 审批。G 验来源、受众、原号、摘要和顺序，回调或查单均按来源修订保存，向相应 Mira 安装可靠投递。批准不等于执行。

   员工离职后，按企业对已受理动作的约定判定后续执行。离职人员不能查阅或领取结果，另获受限核对资格的主体才可查原号。只补事实不启动新动作。详见[交易确认和离职分支](../../../../task/02-mcp-gateway-and-reuse.md)。
4. Mira 在 066 去重并登记进度，等待条件满足才消费一次。取消或失权仍核原单，不自动交付、重启或撤销。外部门户代表用户时，G 按稳定客户端和实际用户登记业务键、核参数意图，门户直接查单，不借用以上任务或平台确认。

下游需要本人追加同意时，G 先冻结本次发送。已证实未发才释放预留，保留适用的原业务号。授权回调不得自动申请。A 委托 B 的步骤已释放后，只剩原提交则按[限定续办](../../MCP统一授权网关.md#dispatch)核本人继续、原委托、当前意图和发件代次。查单另核读权，可信终态可补交付时不再次请求企业。

| 等待原因 | 状态 | 如何继续 |
| --- | --- | --- |
| 本人确认、补料 | `confirmation` 或 `paused` | 未领取的尝试只放行一次，未到预约时间不执行。已释放且还要计算才建下一次尝试 |
| 缺下游同意，已证明未发 | `paused`，原因为 `interaction_required` | 回调仅更新授权。原方明确继续后重验，已受理或结果不明转原号核对 |
| 企业已受理 | `enterprise_pending` | 等待可验证的企业结果，超时仅提醒或查单 |
| 原单已发，查询进度另需同意 | 保留 `enterprise_pending` 或 `unknown`，仅对该次读建立交互 | 终态先到关闭待发查询。授权先到仅能由原方继续读。失权后由独立核对服务凭原号查证，不向失权者展示 |
| 结果不明 | `unknown` | 只查原号，禁止重发和开启下一轮。无证据不能推定未送达 |

内部协作使用被委托助手自己的环境。远端委托复用持久步骤标识，不能把每次执行的编号作为远端业务唯一依据。

## 03　回执、断线与补救

![回执、断线与补救](03-回执异常怎样处理.svg)

| 事实 | 可执行操作 |
| --- | --- |
| 只有发送记录，未确认送达 | 使用获准的只读查单能力。缺能力时由有权者联系企业补证，人工说明不能伪造成功回执 |
| 企业确认未受理且允许重试 | 核现权、原参数与新的提交确认，按原号续办，不能重做前序成功步骤 |
| 拒绝或参数错误 | 保留原因和原号，若修改实质内容，先核清旧单，再另建请求并确认 |
| 已出库，汇总中断 | 匹配原号与正式回执。无剩余步骤才可补记办结。仍需计算则恢复原会话，跳过已完成步骤 |
| 取消与扣库竞争 | 平台取消和外部办理分别记录。撤销或冲正须由企业另行受理，关联原单并保留两份证据 |

在隔离安装中，按[身份与空间验收](../../../../task/01-identity-and-space.md)和[网关专项验收](../../../../task/02-mcp-gateway-and-reuse.md)核对各入口。企业审批、实际扣减与原号查单分别取证。演练记录不能替代真实仓储环境的验收。

### 实现入口

- [业务办理](../../../../apps/web/src/modules/management/business/pages/platform/index.vue)　`apps/web/src/modules/management/business/pages/platform/index.vue`
- [业务待办](../../../../apps/web/src/modules/management/business/pending.ts)　`apps/web/src/modules/management/business/pending.ts`
- [发布审核](../../../../apps/web/src/modules/management/reviews/pages/db03/index.vue)　`apps/web/src/modules/management/reviews/pages/db03/index.vue`
- [网关审核](../../../../apps/web/src/modules/management/gateway/components/OrderReview/index.vue)　`apps/web/src/modules/management/gateway/components/OrderReview/index.vue`
- [任务取消](../../../../apps/web/src/modules/workbench/tasks/pages/db03/index.vue)　`apps/web/src/modules/workbench/tasks/pages/db03/index.vue`
- [Java 企业操作](../../../../apps/api-java/src/main/java/io/mira/platform/enterprise/Enterprise.java)　`apps/api-java/src/main/java/io/mira/platform/enterprise/Enterprise.java`
- [Hono 企业操作](../../../../apps/api-hono/src/modules/enterprise/service.ts)　`apps/api-hono/src/modules/enterprise/service.ts`
- [Java 订单](../../../../apps/api-java/src/main/java/io/mira/platform/enterprise/EnterpriseOrders.java)　`apps/api-java/src/main/java/io/mira/platform/enterprise/EnterpriseOrders.java`
- [Hono 订单](../../../../apps/api-hono/src/modules/enterprise/orders.ts)　`apps/api-hono/src/modules/enterprise/orders.ts`
- [网关发送](../../../../services/gateway/src/dispatch.ts)　`services/gateway/src/dispatch.ts`
- [原单回归](../../../../tests/platform/db03-enterprise.test.mjs)　`tests/platform/db03-enterprise.test.mjs`

---

上一章　[13 数字员工](../13-数字员工/README.md)　·　[本卷目录](../README.md)　·　下一章　[15 回答质量与数据核验](../15-回答质量与数据核验/README.md)
