# Agent v3 架构与产品问题清单

[待办总览](../task/README.md) · 更新于 2026-12-14。共 18 项，P0 有 12 项，P1 有 6 项。每项勾选框用于记录回归验收。关联的开发任务和问题可共用证据。

| 分类 | 编号 | 处理方式 |
| --- | --- | --- |
| Bug（8 项） | 02、06、07、08、10、13、15、17 | 复现异常，覆盖正常和异常路径 |
| 架构偏差（3 项） | 01、03、09 | 同步修改实现、界面说明和旧测试 |
| 已确认决策（4 项） | 04、05、11、12 | 保留 2026-12-13 确认的业务规则 |
| 产品能力缺口（3 项） | 14、16、18 | 增加业务核验、审批检查与知识更新规则 |

本次将 03、04、06、08、09、12 调至 P0，10、11 调至 P1。新增 13–18 的现象来自本地样例、模拟状态或代码检查，未据此推算真实业务的出错率。

## P0

<a id="issue-01"></a>

### 01 · 架构偏差 · 回滚覆盖未发布的草稿

分开管理草稿修订与发布修订。回滚只追加发布快照并切换线上版本。同步更新[回滚提示](../apps/web/src/features/agents/components/Releases.vue#L219)、[旧测试](../apps/api/tests/integration/agents/domain.integration.ts)和[交互设计](../docs/设计/交互设计/02-Agent与Soul/README.md)。[回滚](../apps/api/src/modules/agents/commands.ts#L207) · [恢复草稿](../apps/api/src/modules/agents/commands.ts#L65)

- [x] **验收**　保留未发布的草稿 r9，线上 v3 回滚到 v1 后生成 v4。刷新后草稿内容和修订号均不变，已撤销的授权仍无效。仅在单独确认「恢复草稿」后改写草稿并递增修订号，线上仍为 v4。

<a id="issue-02"></a>

### 02 · Bug · MCP 原样刷新中断任务并暂停数字员工计划

目录刷新会改写参与依赖计算的同步时间。与 [09](#issue-09) 一起拆分同步时间、工具定义和授权修订。[目录刷新](../apps/api/src/modules/mcp/commands.ts#L38) · [依赖摘要](../apps/api/src/domain/core.ts) · [岗位校验](../apps/api/src/modules/staff/staff-policy.ts#L132) · [计划暂停](../apps/api/src/modules/staff/plans.ts#L202)

- [x] **验收**　同一服务原样连续刷新两次，试跑、待审申请、在途任务与岗位授权保持有效，下一次计划只派单一次。再撤销其中一项授权，仅依赖该项的操作被阻止。

<a id="issue-03"></a>

### 03 · 架构偏差 · 发布审批未锁定具体试跑记录

申请时固定试跑编号、各题结果、草稿修订、依赖摘要、题集版本和使用范围。审批页与发布快照使用同一份依据。[申请](../apps/api/src/modules/agents/commands.ts#L110) · [发布](../apps/api/src/modules/agents/commands.ts#L195) · [审核页](../apps/web/src/features/quality/pages/Reviews.vue) · [QA-01](../task/ai-answer-quality.md#qa-01)

- [x] **验收**　用试跑 A 提交，审批期间同一配置又完成试跑 B。审核页与发布记录均关联 A。改变题集或关键依赖后旧申请失效，不能自动改用 B 放行，提示重新提交。

<a id="issue-04"></a>

### 04 · 已确认决策 B · 运行环境关键参数改变后仍能沿用旧试跑

按实际执行参数判定试跑是否有效。对已开始任务保留原环境版本，权限收紧时立即复核。[环境配置](../apps/api/src/modules/execution/environments.ts) · [依赖摘要](../apps/api/src/domain/core.ts) · [任务恢复](../apps/api/src/modules/execution/environments.ts)

- [x] **验收**　分别改变引擎、执行镜像、最大轮次、工具或外连权限，关联试跑和待审申请均失效。只改名称、描述无需重跑。旧任务续办沿用原版本，权限已收紧的步骤停止，恢复权限不能复活失效审批。

<a id="issue-06"></a>

### 06 · Bug · 交办要求和复核结论被静默截断

交办前校验分工与问题拼接后的总长度。保留完整协作意见，人工复核与审批依据使用同一全文。[交办](../apps/api/src/modules/runtime/collaboration.ts) · [答复](../apps/api/src/modules/runtime/answer.ts) · [人工复核](../apps/api/src/modules/runtime/collaboration.ts)

- [x] **验收**　把关键限制放在 5,000 字问题末尾，拼接超限时派发前提示调整，子任务数为 0。合法长度完整送达。将「暂缓采购」放在回复第 2,400 字之后，复核人可见并能据此驳回，改动末尾结论后旧批准无效。

<a id="issue-08"></a>

### 08 · Bug · 每分钟用量统计与限流不一致

按模型每次请求的时间计算最近 60 秒用量，与 [12](#issue-12) 共用 [COST-01](../task/cost-control-and-operations.md#cost-01) 的调用记录。[用量统计](../apps/api/src/modules/billing/usage.ts) · [下一轮检查](../apps/api/src/modules/billing/usage.ts)

- [x] **验收**　每分钟限 1 次，无其他调用。首次请求后第 59 秒统计为 1 且拦截，第 61 秒统计为 0 且同一运行可继续。被拦截的请求不计次，放行后统计恢复为 1。

<a id="issue-09"></a>

### 09 · 架构偏差 · MCP 工具 ID 随定义变化

分开保存稳定工具 ID、定义指纹和授权修订。绑定当前核准的工具版本，缺少有效引用时拒绝执行，不推断对应关系。[工具标识](../apps/api/src/modules/mcp/mcp.ts#L312) · [刷新授权](../apps/api/src/modules/mcp/commands.ts) · [02](#issue-02)

- [x] **验收**　同一服务有甲、乙两个工具。修改甲的描述或参数，甲的 ID 不变、指纹变化，新旧记录均能追溯到引用它的 Agent、版本和岗位。甲的旧绑定在重新授权前不可执行，乙继续可用。

<a id="issue-12"></a>

### 12 · 已确认决策 B · 等待审批时未调用模型也会扣减额度

运行登记与实际请求分别计量。等待时释放运行资源，主、子 Agent 按各自实际请求计次。[运行登记](../apps/api/src/modules/runtime/runtime.ts) · [每日计数](../apps/api/src/modules/billing/usage.ts#L79) · [协作复核](../apps/api/src/modules/runtime/collaboration.ts) · [模型调用](../apps/api/src/modules/runtime/model.ts) · [COST-01](../task/cost-control-and-operations.md#cost-01)

- [x] **验收**　团队每日限 2 次，子 Agent 调用 1 次，主 Agent 未调用即等待复核。等待时该任务不占并发和工作区，批准及恢复后仍余 1 次。主 Agent 实际请求一次后余额归零，再次请求被拒。

<a id="issue-13"></a>

### 13 · Bug · 要求逐行核对库存时可能只读到表头

本地模拟模型接收端时，三种整表问法都只收到了表头，指定 ID0253 可以取到该行。把全量检查与按条件查找分开，明确实际处理范围。[文件节选](../apps/api/src/modules/knowledge/knowledge.ts) · [模型输入](../apps/api/src/modules/runtime/answer.ts) · [QA-02](../task/ai-answer-quality.md#qa-02)

- [x] **验收**　用 1,000 行 CSV 和等价 Excel，唯一负库存为第 253 条数据 ID0253、-2 盒。要求查遍全表时逐行处理 1,000 条且只报该条。模拟批次失败，显示已处理和剩余范围，不能宣称全表正常。单独查 ID0253 仍能命中。

<a id="issue-14"></a>

### 14 · 产品能力缺口 · 关键词齐全但责任人填反仍可通过发布测试

在强制测试的内存样例中，模拟错误答案通过了关键词检查并成功发布。保留字面检查，新增字段对应关系和业务结果核验。[关键词判断](../packages/domain/src/types.ts) · [发布检查](../apps/api/src/modules/agents/commands.ts#L216) · [QA-01](../task/ai-answer-quality.md#qa-01)

- [x] **验收**　对「小林周二补牛奶，纸巾盘点另行安排」启用必过的逐项核对。将小林和周二填到纸巾行时，即便关键词齐全也须指出错行并阻止发布。正确保留补牛奶的负责人和时间、纸巾两项待确认后可通过。

<a id="issue-15"></a>

### 15 · Bug · 多轮模型调用拉低运行完成率

用量页把成功运行数除以模型调用数。模拟 1 次成功运行、3 次调用时显示 33.3%。分开按运行、调用和业务任务统计。[用量汇总](../apps/api/src/modules/billing/usage.ts) · [页面公式](../apps/web/src/features/billing/pages/Usage.vue) · [COST-01](../task/cost-control-and-operations.md#cost-01)

- [x] **验收**　上述样例显示运行 1 次、调用 3 次、运行成功率 100%。再加入 1 次失败运行，运行成功率为 50%。待审任务不算已办完，未验收事项不算人工通过。页面、接口与导出口径一致。

<a id="issue-17"></a>

### 17 · Bug · 删除对话会移除仍需核对回执的关联任务

在内存库模拟任务失败、操作送达未知的状态，删除对话后关联任务被删除。独立保留核对所需的最少记录。[删除对话](../apps/api/src/modules/jobs/update.ts#L19) · [保留待核对记录](../apps/api/src/modules/retention/retention-plan.ts#L352) · [状态判断](../packages/domain/src/web.ts#L25) · [产品 02](../task/product-readiness.md#product-02) · [LOG-03](../task/log-center.md#log-03)

- [x] **验收**　模拟外部系统已受理但响应中断，删除对话并重启。聊天正文与附件文字不可再读，获准人员仍可按操作编号查待核对项、审批依据编号及负责人。补录回执仅结案一次，无重复提交，未授权人员查不到详情。

## P1

<a id="issue-05"></a>

### 05 · 已确认决策 C · 跨团队知识库接入能力尚需核实

优先只读接入权威库，通过统一接口适配原库与自建库。仅对资料缺失或原库长期无法满足要求、且获准独立保管的范围自建。[检索](../apps/api/src/modules/knowledge/knowledge.ts) · [来源复核](../apps/api/src/modules/knowledge/library-access.ts#L189) · [QA-03](../task/ai-answer-quality.md#qa-03)

- [ ] **验收**　与原库团队记录逐人授权、文档编号、版本定位、原文鉴权、撤权时限、并发、可用性和费用的确认结果。用两个权限不同的账号实测，结果与原库一致。撤权后在约定时限内阻止访问，来源或授权无法核实时暂停检索和历史复用。未完成对端验证的库保持待接入。

  **待原库联验**　[模拟跨团队知识库](../apps/api/tests/integration/governance/policy-doc.integration.ts)验证两端权限取交集，缺少双账号确认时拒绝启用，撤权后停止检索和复用。真实原库保持待接入，仍需与原库团队用两个账号核对文档编号、版本、逐人授权、原文访问及撤权时限，并确认并发、可用性和费用。

<a id="issue-07"></a>

### 07 · Bug · 远端 A2A 状态查询短暂失败触发取消

取得远端任务编号后按原编号有限重试查询，次数耗尽保留编号供续查。[查询](../apps/api/src/protocols/a2a.ts) · [取消](../apps/api/src/protocols/a2a.ts) · [产品 01](../task/product-readiness.md#product-01)

- [x] **验收**　运行中查询遇到一次 503 后恢复，只派单一次，未发送取消。持续失败直到重试耗尽，重启后能按原编号续查。用户明确取消后，对端未确认时显示待确认，确认后才显示已取消。

<a id="issue-10"></a>

### 10 · Bug · MCP 业务拒绝被提示为参数错误且要求核对回执

按约定错误码区分参数错误、明确业务拒绝、服务异常和送达未知。服务异常另行判断送达状态。[工具响应](../apps/api/src/modules/mcp/mcp.ts) · [步骤状态](../apps/api/src/modules/operations/program.ts) · [产品 02](../task/product-readiness.md#product-02)

- [x] **验收**　分别模拟参数缺失、明确拒绝、服务不可用且确认未送达、已发出但响应中断。前三种分别提示修正参数、处理拒绝原因、检查服务。只有最后一种进入「需核对回执」并阻止自动重发。

<a id="issue-11"></a>

### 11 · 已确认决策 B · 数字员工没有试岗记录也能直接上岗

首次上岗前至少完成一次试岗，记录本工号的交付物、确认人和确认时间。[上岗入口](../apps/web/src/features/staff/components/TrialSteps.vue) · [状态切换](../apps/api/src/modules/staff/profiles.ts) · [产品 11](../task/product-readiness.md#product-11)

- [x] **验收**　无试岗、试岗未确认、借用其他工号的结果均无法上岗。按钮提示原因和试岗入口，服务端也拒绝。本人试岗交付物经有权人员确认后可上岗，此后才可启用计划和获准操作。

<a id="issue-16"></a>

### 16 · 产品能力缺口 · 双人审批可能没有合格的审批人

单人团队可以保存双人审批并提交发布申请，申请人不能自批，申请无人能处理。设置与提交时均检查资格和可用性。[规则设置](../apps/web/src/features/quality/pages/Reviews.vue) · [规则保存](../apps/api/src/modules/teams/workspace.ts#L41) · [产品 08](../task/product-readiness.md#product-08)

- [x] **验收**　单人团队配置时明确显示缺少审批人的原因和解决入口。无合格人时提交不能进入无人处理的待审队列。加入合格成员后可提交并由其审批，申请人仍不能自批。撤销唯一审批人的资格后原单提示重新分配。

<a id="issue-18"></a>

### 18 · 产品能力缺口 · 知识更新后缺少关联记忆有效性复核

本地样例中，新版文档已进入索引，旧版来源仍可通过可读性检查。历史查阅与当前适用性需分别判断。[来源检查](../apps/api/src/modules/knowledge/library-access.ts#L189) · [记忆引用](../apps/api/src/modules/staff/staff-data.ts#L227) · [产品 07](../task/product-readiness.md#product-07)

- [x] **验收**　采购审批门槛由 5,000 元改为 3,000 元生效后，引用旧版的岗位记忆标记待复核。4,000 元申请不得沿用旧门槛直接放行。在途任务执行前复核，有权限者可查历史依据，撤权后不可查看或复用。
