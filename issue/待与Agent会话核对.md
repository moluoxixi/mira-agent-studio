# Agent 技术方案 · 13 项待核对问题

2026-12-21　**已撤回本次对 Agent 主工作区的修改，13 项均待用户核对。** 下表列出原文、疑点和建议，尚未据此新建 worktree。用户确认后再在独立 worktree 修改选定项。

当前项目沿用原技术卷的 00–22 章、技术速览和五份工程附表。后端使用 Java。**阿里云 Agent Sandbox 是缺省选项，允许改选其他提供方。** 不把当前项目的默认值、Java 框架或工程名回写成 Mira 的现行要求。

## 01–09　原稿中的规则与边界

以下位置按撤回后的原稿标注。第 10、11 章包含原有的未提交草稿。右栏是供核对的建议，尚未验证运行代码。

| 编号及原文位置 | 发现的问题 | 建议处理与复核场景 |
| --- | --- | --- |
| 01 · [换版](/Users/mmhm/workspace/Agent/docs/设计/技术设计/11-运行环境/README.md#L39)与[会话继承](/Users/mmhm/workspace/Agent/docs/设计/技术设计/10-对话与任务/README.md#L105) | “新版供新任务使用”与同一正式会话沿用原版冲突 | 首次正式提交固定环境和套件的 ID、版本。发布新版后，同一会话再问一轮、审批续办或重试仍沿用原引用，新会话才可选新版 |
| 02 · [两个摘要的定义](/Users/mmhm/workspace/Agent/docs/设计/技术设计/10-对话与任务/README.md#L152)与[提交条件](/Users/mmhm/workspace/Agent/docs/设计/技术设计/10-对话与任务/README.md#L156) | 声明指纹和套件绑定摘要输入不同，互相比对会误拒绝有效组合 | 各自与登记中的对应值核对。两者不同但分别匹配应通过，单改任一项必须拒绝。实例归属摘要另验 |
| 03 · [根运行唯一性](/Users/mmhm/workspace/Agent/docs/设计/技术设计/10-对话与任务/README.md#L162)与[并发领取](/Users/mmhm/workspace/Agent/docs/设计/技术设计/11-运行环境/README.md#L155) | 旧根租约过期后再建根，与同一次尝试只能有一个根运行冲突 | 用租户、团队、任务、尝试唯一定位根。并发领取只能建一个根，过期走接管或恢复，真正重试才开启新尝试 |
| 04 · [子运行唯一键](/Users/mmhm/workspace/Agent/docs/设计/技术设计/10-对话与任务/README.md#L164) | 用新生成的 childRunId 去重，重发相同委托时会得到不同键 | 父运行先保存稳定的 delegationId 和请求摘要。同租户、团队、父运行和委托只创建一次，同键换内容拒绝。子运行不重新领取父任务租约 |
| 05 · [创建超时](/Users/mmhm/workspace/Agent/docs/设计/技术设计/11-运行环境/README.md#L157)与[验收预期](/Users/mmhm/workspace/Agent/docs/设计/技术设计/11-运行环境/README.md#L198) | 假设所有提供方都能按本地幂等键回查。超时或握手失败时可能遗留资源 | 模拟已创建但响应丢失。能查就找回原回执，无法确认就进入 cleanup-pending，不换键重建。已分配但握手失败也要回收 |
| 06 · [写终态](/Users/mmhm/workspace/Agent/docs/设计/技术设计/10-对话与任务/README.md#L121)与[写终态意图](/Users/mmhm/workspace/Agent/docs/设计/技术设计/10-对话与任务/README.md#L174)，[状态表](/Users/mmhm/workspace/Agent/docs/设计/技术设计/11-运行环境/README.md#L111)与[状态机](/Users/mmhm/workspace/Agent/docs/设计/技术设计/11-运行环境/README.md#L170) | 一处要求先写最终结果，一处要求先保存收尾意图。实例状态表还遗漏 finalizing 和 releasing | 先存意图与业务回执，再释放并持久化证明，结果明确后才结案。在释放前、释放中、释放后未结案三个位置中断，恢复均不得重复执行外部动作 |
| 07 · [接管](/Users/mmhm/workspace/Agent/docs/设计/技术设计/11-运行环境/README.md#L157)、[重复释放](/Users/mmhm/workspace/Agent/docs/设计/技术设计/11-运行环境/README.md#L175)与[补交终态](/Users/mmhm/workspace/Agent/docs/设计/技术设计/11-运行环境/README.md#L181) | 接管必须换 leaseId，重放清理却要求旧 leaseId。已释放的实例也无法再续租 | 清理凭当前租约授权，按实例与原提供方回执去重。接管后能继续清理，旧持有人不能写入。释放后凭有效任务租约、原运行意图和释放证明补交终态 |
| 08 · [A2A 子运行](/Users/mmhm/workspace/Agent/docs/设计/技术设计/10-对话与任务/README.md#L196)与[入站接收](/Users/mmhm/workspace/Agent/docs/设计/技术设计/12-协作与A2A/README.md#L45) | 统一把外部 A2A 请求记为本地子运行，入站委托可能没有本地父运行 | 入站受理为本地独立任务和根运行。向外委托才在本地父运行下建子运行，远端标识只用于关联，取消未知时暂停核对 |
| 09 · [断线续编](/Users/mmhm/workspace/Agent/docs/设计/技术设计/17-文件与数据/README.md#L168)与[实例归属](/Users/mmhm/workspace/Agent/docs/设计/技术设计/11-运行环境/README.md#L124) | 只凭同一作者、页面和会话复用沙箱，可能违反实例不能跨运行复用的约束 | 同一有效运行重连前核权和验租约。新运行只能在新实例用私有检查点恢复，不自动保存或发布 |

## 10–13　需要结合并行方案确认的事项

这四项涉及范围、版本或验证条件，需对照合并后的 [平台演进方案](../docs/设计/平台演进方案.md)、[审核报告](../docs/设计/方案多维度审核报告.md)和[跨项目适配说明](../docs/设计/技术设计/补充资料/23-方案校核与跨项目适配.md)（原指向 `Agent-platform-design` 工作树，现已收敛至主仓库）。

| 编号及位置 | 对齐时需要确认的内容 | 当前项目的处理 |
| --- | --- | --- |
| 10 · [管理权限](../docs/设计/技术设计/11-运行环境/README.md#L15)与[并行稿 11.06](../docs/设计/技术设计/11-运行环境/README.md#L228) | 区分配置底层提供方的权限和普通用户在已发布组合中选择的权限。核对默认项的优先次序、多个模板的确认方式，以及 Docker 直连与首批四种组合的关系 | 新对话允许分别改选沙箱与 Harness，显式选择优先。阿里云、OpenSandbox 各搭配 DSH 或 Codex 分别验证。保留 Docker 直连和扩展入口，未经验证不开放，不替用户暗换组合 |
| 11 · [任务事件](../docs/设计/技术设计/10-对话与任务/README.md#L52)、[节点日志](../docs/设计/技术设计/11-运行环境/README.md#L92)、[响应确认](../docs/设计/技术设计/21-跨模块调用链/README.md#L49)与[并行稿 23.03](../docs/设计/技术设计/补充资料/23-方案校核与跨项目适配.md#L27) | 区分任务事件号、节点应答游标、适配器源事件号和业务操作号。核对哪些通道真的有 WAL、断流可补拉到哪里，以及同名 eventId 的作用域 | 保留原任务内 seq、浏览器 Last-Event-ID、正文偏移和节点确认。未假设所有提供方支持适配器日志重放，需按通道联验 |
| 12 · [现有换源流程](../docs/设计/技术设计/08-知识库/README.md#L75)与[并行稿 T、D、K](../docs/设计/平台演进方案.md#L27) | 原稿使用平台单源，并有全平台换源流程。并行方案提出租户单源、启用后不换源和企业目录定时同步。需要明确生效版本、历史数据归属、撤权与迁移范围 | 本轮仅按原目录做 Java 与沙箱适配，保留原有身份、知识及存储规则。未把新增的租户与目录需求并入当前项目 |
| 13 · [实现差异](/Users/mmhm/workspace/Agent/docs/设计/技术设计/10-对话与任务/README.md#L182)、[恢复顺序](/Users/mmhm/workspace/Agent/docs/设计/技术设计/11-运行环境/README.md#L181)、[断线续编](/Users/mmhm/workspace/Agent/docs/设计/技术设计/17-文件与数据/README.md#L168)与[阅读版](/Users/mmhm/workspace/Agent/docs/设计/技术设计/index.html) | 设计稿包含新增持久化、恢复和联验要求。需按对方最终工作树复核 Markdown、图源、网页、PDF 和验证清单是否一致 | 当前项目已独立生成网页和 PDF。原仓库的生成、提交和同步留到双方对齐后处理 |

## 撤回核验与后续基线

- 主工作区 `Agent` 仍在 `69c358b`。第 10、11 章各保留原有 134 行未提交草稿。撤回后的文件内容标识与修改前一致，分别为 `f0b10db`、`68228ae`。第 17 章恢复为 `7d3d92d`，技术卷目录恢复为 `538b2d6`，本次新增的第 23 章及原目录链接已移除。
- 直接从该提交创建 worktree 不会带入上述未提交草稿。核对后先确定采用的草稿版本，再迁入需要的内容。
- **并行稿有重叠。** 撤回时只读比对发现，另一会话的 `Agent-platform-design` 第 10、11 章分别有 12 行、14 行与此前修订后的文字相同。第 17 章没有该段修订。请在合并并行稿前核对，避免重新带回未采纳的建议。
- 当前项目的[运行环境](/Users/mmhm/workspace/agent项目/contract/busyming-agent-platform-spec/设计方案-wanglun/11-运行环境/README.md)、[部署参数](/Users/mmhm/workspace/agent项目/contract/busyming-agent-platform-spec/设计方案-wanglun/22-工程索引/04-部署参数.md)和[测试入口](/Users/mmhm/workspace/agent项目/contract/busyming-agent-platform-spec/设计方案-wanglun/22-工程索引/05-测试入口.md)可作为对照。当前项目的目录结构、默认值与原仓库的发布范围分开核对。
