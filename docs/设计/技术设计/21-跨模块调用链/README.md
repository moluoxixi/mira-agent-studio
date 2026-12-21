# 21　跨模块调用链

[系统设计总入口](../../README.md)　/　[本卷目录](../README.md)　/　上一章 [20 部署与恢复](../20-部署与恢复/README.md)　/　下一章 [22 工程索引](../22-工程索引/README.md)　/　交互对应 [13 业务全流程](../../交互设计/13-业务全流程/README.md)

本章将控制器、领域规则、表和外部调用对齐。图中箭头是处理关系，同一个控制进程内的普通函数调用不会产生额外的网络服务。示例字段只表示参与判断的部分，完整数据结构见工程索引。
## 01　发布依据经过的模块

![发布依据经过的模块](01-发布依据经过的模块.svg)

### 配置保存与发布为什么有多次校验

| 阶段 | 调用位置 | 需要固定的依据 |
| --- | --- | --- |
| 保存 | `/api/action → change → changeAgent` | `agent.save` 验证配置形状和版本。已有草稿改写前比较 `rev`，写入新草稿后递增 |
| 解析 | `domain/core.ts → resolveConfig` | 模型、环境、团队范围、Skill 版本、协作者和服务能力。MCP 路由还要核对工具定义 |
| 试跑 | `/api/run → Runtime.run` | 草稿配置和当时有效依赖。调用产生独立运行记录，必须有查询结果时交付前检查 `lookupGate` |
| 发布 | `agents/commands.ts` 和 `agents/releases.ts` | 再看测试集、依赖、发布范围、试点和审批基线。审批期间发生变化，不能让旧审批覆盖新配置 |
| 正式运行 | `/api/jobs → enqueue → execute` | 记录所选发布版本，并按执行当时的成员、资源和业务身份重新核对 |

团队 Soul 关联要求该版正文与 `config.prompt` 完全相等。来源消失时，如果原绑定和正文未变，另存可以保留正文并去掉已失效的来源引用。指定一份新的无效关联会被拒绝。个人复制的正文不会因此变成团队共享引用。

Skill 私有草稿走 `/api/skillDrafts`，发布走 `skill.save`。草稿比较所属团队、本人和修订时间。`consumeSkillDraft` 与团队资源写入在同一次事务中处理。并发编辑失败时，保留可恢复草稿与原发布版本。
## 02　内部和外部工具调用

![内部和外部工具调用](02-内部和外部工具调用.svg)

### 内部工具执行与外部 MCP 请求如何分开

内部任务在 `registerCapabilities` 注册可申请的操作。`Program.fixed`、`Program.request` 和 `Program.resume` 区分指定动作、模型提出的动作和已有步骤。`Program.invoke` 处理执行前的状态约束。调用团队服务时解析实际的来源与能力，通过业务连接访问下游。操作的申请、审批与回执可关联到任务和步骤。

外部请求由 `publishedRoute` 识别版本化服务地址，`publishedMessage` 核对绑定和应用证明。`tools/list` 返回可见工具的名字、描述与输入结构。`tools/call` 再核对工具、参数和目标。当前对外路径只支持满足条件的托管只读查询，整次处理另有 15 秒超时。对外请求用独立调用标识追踪，不生成内部对话或运行记录。

| 改动 | 应当观察的结果 | 检查位置 |
| --- | --- | --- |
| 一个工具被两个服务复用 | 每个组合服务各自比对保存时绑定的定义，已发布 Agent 不会自动获得新增工具 | `mcp/servers.ts`、`mcp-bindings.ts` |
| 应用拿到的范围比服务更窄 | `tools/list` 只包含允许的交集，调用也要重新确认 | `gateway/server-protocol.ts`、`server-access.ts` |
| 身份确认后授权发生变化 | 在访问业务系统和返回调用结果的关键位置重新核对 | `gateway/server-trust.ts`、`server-protocol.ts` |
## 03　按步骤结果判断能否继续

![按步骤结果判断能否继续](03-按步骤结果判断能否继续.svg)

### 对照一次有依据的查询和一次结果不明的写入

知识检索先确定唯一活动来源、请求身份、授权范围及可用连接，再走本地索引或外部提供方。阅读文档、检索片段、返回来源和导出需要各自的判断。工具查询能够提供字段，但不能把工具结果等同于取得整个知识文档的权限。

`lookupGate` 只查看本次执行的完成步骤。知识结果要有来源和非空正文。工具操作必须属于本 Agent 已解析的只读能力。附件、前一轮答复、协作意见和写操作回执不能替本轮满足条件。程序把步骤信息交给运行时，完成交付校验和必要的工作区回收后，才将结果交给任务层。

写入路径还必须关心外部业务是否已经受理。`operations.ts` 维护操作号及状态。若进程在请求发出后中断，下次启动先读取原操作。仍在发送或没有足够记录时，标记结果未知。可以使用已登记的回执能力查询，无法查询时保留原编号走人工核对，不能通过重建任务直接再发一次。
## 04　独立节点一次响应的确认

![独立节点一次响应的确认](04-独立节点一次响应的确认.svg)

### 三个不同的确认点

| 确认点 | 写入先后 | 出错后的处理 |
| --- | --- | --- |
| 任务状态和事件 | `JobRepository` 写状态与事件，`jobEvents.seq` 在本任务内递增 | 订阅失败按原序号补读，越过窗口就重置 |
| 独立节点命令 | 验证响应，递增游标，保存运行，等待中心提交后确认节点消息 | 重新连接时先按执行身份、游标和已有响应判断，不能重放业务调用 |
| 业务系统 | 操作号、发送状态、下游结果各有记录 | 即使本地没有最终正文，也有可能已经受理。必须先核对原回执 |

排查时优先用团队、会话、任务与尝试编号查 `jobs`，再沿 `runs` 的主从关系查模型及协作，按操作号找 `operations`，最后用 `billingCalls` 核对计量。外部 MCP 直接从网关的调用标识和应用授权进入。

### 实现入口

- [保存与发布](../../../../apps/api/src/modules/agents/commands.ts)　`apps/api/src/modules/agents/commands.ts`
- [草稿消费](../../../../apps/api/src/modules/skills/drafts.ts)　`apps/api/src/modules/skills/drafts.ts`
- [内部能力](../../../../apps/api/src/modules/agents/capabilities.ts)　`apps/api/src/modules/agents/capabilities.ts`
- [步骤执行](../../../../apps/api/src/modules/operations/program.ts)　`apps/api/src/modules/operations/program.ts`
- [业务回执](../../../../apps/api/src/modules/operations/operations.ts)　`apps/api/src/modules/operations/operations.ts`
- [外部协议](../../../../apps/api/src/modules/gateway/server-protocol.ts)　`apps/api/src/modules/gateway/server-protocol.ts`
- [查询门槛](../../../../apps/api/src/modules/runtime/lookup.ts)　`apps/api/src/modules/runtime/lookup.ts`
- [远端确认](../../../../apps/api/src/modules/execution/remote-runner.ts)　`apps/api/src/modules/execution/remote-runner.ts`

---

上一章　[20 部署与恢复](../20-部署与恢复/README.md)　·　[本卷目录](../README.md)　·　下一章　[22 工程索引](../22-工程索引/README.md)
