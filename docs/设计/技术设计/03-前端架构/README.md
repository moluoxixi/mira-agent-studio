# 03　前端架构

[系统设计总入口](../../README.md)　/　[本卷目录](../README.md)　/　上一章 [02 身份与团队](../02-身份与团队/README.md)　/　下一章 [04 Agent与Soul](../04-Agent与Soul/README.md)　/　交互对应 [01 工作台与导航](../../交互设计/01-工作台与导航/README.md)

前端是一个 Vue 单页应用。工作台外壳持有身份和当前团队，功能页面持有本地草稿和临时选择，服务器保留最终生效的权限与版本。需要先知道某个状态属于哪一层，才能判断何时应当替换、保留或作废。
## 01　前端状态与依赖

![前端状态与依赖](01-前端状态与依赖.svg)

### 路由和状态的归属

| 数据 | 持有人及读取点 | 更新规则 |
| --- | --- | --- |
| 入口、页面与对象 | `studio.ts` 把 `location.hash` 存为 `current`，计算 `page`、`routeTeam` 和 `active` | 地址片段只定位页面和对象。对象从当前团队的可见投影中查找 |
| 工作区 | `init()` 与 `refresh()` 负责 `start`、`state` 和初始团队选择 | 每次请求递增 `seq`，只允许最新响应替换工作区。以当前团队和当前用户为准 |
| 权限派生 | `state`、`team`、`admin`、`edit` 和 `publish` | 根据当前投影计算。真正调用动作时，服务端再次核对身份和团队 |
| 资源编辑 | 各功能页面的表单、组合函数和修订记录 | 允许编辑器保留独立草稿。高影响提交必须核对变更对象和最新修订 |
| 任务与正文 | `useWork` 保存列表与交付数据，`useJobFeed` 合并当前订阅结果 | 以团队、任务、尝试和更新时间判断覆盖关系。新一轮不能接收旧轮的正文 |
| 界面偏好 | 浏览器侧的折叠、布局、上一次团队等信息 | 仅作为初值。若该团队已移除，重新选择当前有权进入的空间 |

启动时先取当前账号与默认团队。按深链接中的目标团队、上次仍有效的团队、默认团队的顺序决定是否再请求一次工作区。团队无效时不能拿旧投影填充新团队。后台的 `sync` 请求只检查是否有变化，返回后仍需确认原视图没有失效。

### 地址片段与功能模块

| 当前位置 | 地址片段 | 进入后的主要操作 |
| --- | --- | --- |
| 工作首页、Agent 中心 | `#home`、`#agents` | 找待办、打开可用版本。编辑者可新建和进入草稿 |
| 草稿与直接使用 | `#edit/对象/团队`、`#use/对象/团队` | 前者进入编辑器，后者单独使用已发布 Agent。地址中的对象编号仍须匹配当前可见对象 |
| 数字员工、对话、任务 | `#staff`、`#chat`、`#tasks` | 委派工作，继续已有会话，处理定时任务和待确认操作 |
| 资源入口 | `#catalog`、`#prompts`、`#skills`、`#mcp`、`#knowledge` | 查找资源，维护 Soul、文件包、工具服务，管理和阅读知识 |
| 复核与治理 | `#reviews`、`#quality`、`#business` | 处理审核、分析反馈、核对业务权限和结果 |
| 记录与费用 | `#runs`、`#changes`、`#logs`、`#usage` | 追踪运行、配置变更、事件和额度 |
| 平台设置 | `#models`、`#connections`、`#environments`、`#platform`、`#team` | 分别维护模型、连接、执行方式、部署设置和成员 |
| 协作与联测 | `#directory`、`#gateway` | 协作目录归到 Agent 导航。网关联测须有单独的联测开关，日常服务在 MCP 页面维护 |

### 依赖方向与按需加载

`apps/web/src/app` 装配页面、覆盖层和全局状态。具体业务放在 `features`，跨业务能力从公开入口引入。控件、HTTP、文件处理和可复用组合函数在 `shared`。共享包提供格式、类型和规则，运行时凭据、模型连接与数据库驱动留在服务端。

页面和弹层使用异步组件。当前加载占位延迟 300 毫秒，20 秒超时后使用失败视图。构建入口跟随 `apps/web/vite.config.ts`。构建资源的缓存策略与入口页区分，已有标签页可能还在按需载入先前构建中的文件。
## 02　提交时的作用域检查

![提交时的作用域检查](02-提交时的作用域检查.svg)

### 一个带团队范围的写请求

`createClient` 在调用开始时保存身份上下文。普通成员请求使用 JSON POST，带 `X-Mira-User` 核对预期用户，同时依赖实际会话。登录、注册、启动和 OIDC 入口有各自的处理条件。启动与工作区查询携带 `skillView: 'index'`，需要文件时再取详情。

- 原件功能启用时，`submitFiles` 将受支持的文件先提交到上传接口，再把引用放入业务请求。业务动作还需要认领对应文件，上传成功不直接改变知识文档或任务。
- 服务端返回 `409` 且含 `impactPreview` 时，客户端在确认影响后带 `impactLock` 重新提交。每次重发前要重新比对账号与团队。普通修订冲突交给该功能的恢复逻辑处理。
- 对含写入的请求，网络失败时先读取当前记录。正式提交用 `nonce` 识别同一次申请。外部操作要依赖操作号和下游回执，不能仅靠重复 HTTP 请求解决。
## 03　实时正文的合并条件

![实时正文的合并条件](03-实时正文的合并条件.svg)

### 从实时数据恢复到权威记录

正式对话使用 `fetch` 读取 SSE 文本帧。`job-stream.ts` 按空行分帧，支持分块和换行差异。跳过重复序号，发现不连续时转入补读。`useJobFeed` 对尝试、正文偏移量和更新时刻逐一核对，无法安全合并就重新读取任务。旧订阅失效时撤销监听。`revoked` 需要清理当前可见内容。

试跑直接消费 `/api/run` 当前请求的事件。正式任务在控制端继续运行，关闭页面只会中止这次订阅。任务的真实取消通过单独的业务动作进入调度与执行模块。详细消息字段见 [技术速览](../00-项目全景/技术速览.md) 和 [任务事件](../10-对话与任务/README.md)。

### 选择值和可见范围的技术约束

单选字段使用稳定 ID 或明确的版本号，不能按数组下标恢复。复选集合要区分来源与具体绑定。上游范围变化时，重新计算下级选项，区分从未选择、原值失效和仍可保留的旧资源。草稿和发布配置中的历史引用需要可追溯，服务端按本次可用性和定义摘要做最终校验。

### 实现入口

- [工作区与路由](../../../../apps/web/src/app/studio.ts)　`apps/web/src/app/studio.ts`
- [Vue 应用壳](../../../../apps/web/src/app/App.vue)　`apps/web/src/app/App.vue`
- [HTTP 封装](../../../../apps/web/src/shared/http/client.ts)　`apps/web/src/shared/http/client.ts`
- [按需加载](../../../../apps/web/src/shared/ui/lazy-view.ts)　`apps/web/src/shared/ui/lazy-view.ts`
- [文件提交](../../../../apps/web/src/shared/files/file-transfer.ts)　`apps/web/src/shared/files/file-transfer.ts`
- [任务订阅](../../../../apps/web/src/features/tasks/composables/useJobFeed.ts)　`apps/web/src/features/tasks/composables/useJobFeed.ts`
- [事件解码](../../../../apps/web/src/features/tasks/job-stream.ts)　`apps/web/src/features/tasks/job-stream.ts`
- [模块边界](../../../../tests/architecture/module-boundaries.test.ts)　`tests/architecture/module-boundaries.test.ts`

---

上一章　[02 身份与团队](../02-身份与团队/README.md)　·　[本卷目录](../README.md)　·　下一章　[04 Agent与Soul](../04-Agent与Soul/README.md)
