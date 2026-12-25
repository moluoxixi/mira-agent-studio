# Mira 工作台目录迁移对照

原 `app/`、`features/` 和 `shared/` 已迁入[工作台现行目录](../../apps/web/AGENTS.md)。旧路径只用于查找历史代码，链接指向当前实现。新增页面直接使用新目录。

## 应用入口与公共目录

以下路径相对 `apps/web/src/`。

| 原位置 | 现位置与分工 |
| --- | --- |
| `app/main.ts` | [index.html](../../apps/web/index.html) 加载 [main.ts](../../apps/web/src/main.ts)，注册 `Btn`，收集模块路由，挂载应用 |
| `app/App.vue` | [App.vue](../../apps/web/src/App.vue) 选择启动、登录、全屏或工作台布局。[工作台布局](../../apps/web/src/layouts/Workbench/index.vue) 承载导航和页面容器，[路由表](../../apps/web/src/router/routes.ts) 按模式和权限解析页面与菜单 |
| `app/studio.ts` | [router/navigation.ts](../../apps/web/src/router/navigation.ts) 管理地址和离开保护。[composables/useSession.ts](../../apps/web/src/composables/useSession.ts) 保存身份与工作区，[composables/useWorkspace.ts](../../apps/web/src/composables/useWorkspace.ts) 管理加载、切换和同步。通用权限归 [permissions/](../../apps/web/src/permissions/)，请求上下文归 [utils/request/](../../apps/web/src/utils/request/) |
| `app/web.ts` | 对话链接归 [router/navigation.ts](../../apps/web/src/router/navigation.ts)，Agent 可用性归 [workbench/agent/permission.ts](../../apps/web/src/modules/workbench/agent/permission.ts)，下载与表格处理归 [utils/files/](../../apps/web/src/utils/files/)。协作发送由 [workbench/directory/client.ts](../../apps/web/src/modules/workbench/directory/client.ts) 实现，任务模块通过 [workbench/directory/public.ts](../../apps/web/src/modules/workbench/directory/public.ts) 调用 |
| `app/Overlays.vue` | [layouts/Workbench/Dialogs.vue](../../apps/web/src/layouts/Workbench/Dialogs.vue) 按原标识装配[通用确认框](../../apps/web/src/components/ConfirmDialog/index.vue)及各模块 `ui.ts` 导出的登录、团队、试用等弹窗 |
| `app/style.css`、`app/layout.css`、`app/web.css` | 同名移入 [styles/](../../apps/web/src/styles/)，加载顺序不变。局部样式跟随页面和组件 |
| `shared/ui/` | 公共组件归 [components/](../../apps/web/src/components/)。`Button.vue` 对应 [BaseButton](../../apps/web/src/components/BaseButton/index.vue)，提示与弹窗状态归 [composables/useUi.ts](../../apps/web/src/composables/useUi.ts)，异步加载归 [router/lazyView.ts](../../apps/web/src/router/lazyView.ts) |
| `shared/composables/`、`shared/http/`、`shared/files/` | 分别归 [composables/](../../apps/web/src/composables/)、[utils/request/](../../apps/web/src/utils/request/)、[utils/files/](../../apps/web/src/utils/files/)，单元测试随实现移动 |

## 页面入口

原 24 个功能中有 19 个包含页面。下表列出这 30 个页面，左列相对原 `src/features/`，右列相对现 `src/modules/`。业务组与菜单分组分别维护。

[页面分流](../../apps/web/src/router/routes.ts)取决于 `state.authorization`。表中「授权」指该字段有值，「常规」指该字段无值。先按模式和地址确定候选页，再检查访问条件。拒绝时显示不可用提示，不能回退到另一模式的同名页面。地址后的省略号表示原来的参数段。

| 原页面 | 现入口 | 保留的地址或条件 |
| --- | --- | --- |
| `home/pages/Home.vue` | [workbench/home/index.vue](../../apps/web/src/modules/workbench/home/index.vue) | 常规 `#home` |
| `agents/pages/Agents.vue` | [workbench/agent/index.vue](../../apps/web/src/modules/workbench/agent/index.vue) | 常规 `#agents` |
| `agents/pages/Editor.vue` | [workbench/agent/pages/editor/index.vue](../../apps/web/src/modules/workbench/agent/pages/editor/index.vue) | 常规 `#edit/...`，保留新建、编辑资格检查和全屏布局 |
| `workroom/pages/Workroom.vue` | [workbench/chat/index.vue](../../apps/web/src/modules/workbench/chat/index.vue) | 常规 `#chat/...` |
| `workroom/pages/PlatformChat.vue` | [workbench/chat/pages/platform/index.vue](../../apps/web/src/modules/workbench/chat/pages/platform/index.vue) | 授权 `#chat`，要求 `platform.read` |
| `staff/pages/Employees.vue` | [workbench/staff/index.vue](../../apps/web/src/modules/workbench/staff/index.vue) | 常规 `#staff/...` |
| `tasks/pages/Tasks.vue` | [workbench/tasks/index.vue](../../apps/web/src/modules/workbench/tasks/index.vue) | 常规 `#tasks` |
| `connections/pages/Directory.vue` | [workbench/directory/index.vue](../../apps/web/src/modules/workbench/directory/index.vue) | 常规 `#directory`，导航仍选中 Agent 中心 |
| `catalog/pages/Catalog.vue` | [resources/catalog/index.vue](../../apps/web/src/modules/resources/catalog/index.vue) | 常规 `#catalog` |
| `catalog/pages/Prompts.vue` | [resources/prompts/index.vue](../../apps/web/src/modules/resources/prompts/index.vue) | 常规 `#prompts`，要求编辑资格 |
| `skills/pages/Skills.vue` | [resources/skills/index.vue](../../apps/web/src/modules/resources/skills/index.vue) | 常规 `#skills`，要求编辑资格 |
| `mcp/pages/Services.vue` | [resources/mcp/index.vue](../../apps/web/src/modules/resources/mcp/index.vue) | 常规 `#mcp`，要求编辑资格 |
| `knowledge/pages/Knowledge.vue` | [resources/knowledge/index.vue](../../apps/web/src/modules/resources/knowledge/index.vue) | 两种模式的 `#knowledge`，授权模式要求 `platform.read`，保留库类型分流 |
| `operations/pages/Business.vue` | [management/business/index.vue](../../apps/web/src/modules/management/business/index.vue) | 常规 `#business` |
| `operations/pages/AuthorizedBusiness.vue` | [management/business/pages/authorized/index.vue](../../apps/web/src/modules/management/business/pages/authorized/index.vue) | 授权 `#home`、`#tasks`、`#business` 共用该页 |
| `operations/pages/ExecutionApprovals.vue` | [management/approvals/index.vue](../../apps/web/src/modules/management/approvals/index.vue) | 授权 `#reviews`，要求 `approve` |
| `quality/pages/Reviews.vue` | [management/reviews/index.vue](../../apps/web/src/modules/management/reviews/index.vue) | 常规 `#reviews`，要求编辑资格 |
| `quality/pages/Quality.vue` | [management/quality/index.vue](../../apps/web/src/modules/management/quality/index.vue) | 常规 `#quality` |
| `gateway/pages/Gateway.vue` | [management/gateway/index.vue](../../apps/web/src/modules/management/gateway/index.vue) | 常规 `#gateway`，同时要求编辑资格和 `gatewayLab` |
| `gateway/pages/PolicyAdmin.vue` | [management/gateway/pages/policy/index.vue](../../apps/web/src/modules/management/gateway/pages/policy/index.vue) | 授权 `#gateway`，要求 `admin` |
| `logs/pages/Logs.vue` | [management/logs/index.vue](../../apps/web/src/modules/management/logs/index.vue) | 常规 `#logs/...` |
| `logs/pages/Records.vue` | [management/runs/index.vue](../../apps/web/src/modules/management/runs/index.vue) | 常规 `#runs/...` 和 `#changes`，后者要求编辑资格 |
| `billing/pages/Usage.vue` | [management/usage/index.vue](../../apps/web/src/modules/management/usage/index.vue) | 常规 `#usage` |
| `models/pages/Models.vue` | [settings/models/index.vue](../../apps/web/src/modules/settings/models/index.vue) | 常规 `#models`，要求编辑资格 |
| `connections/pages/Connections.vue` | [settings/connections/index.vue](../../apps/web/src/modules/settings/connections/index.vue) | 常规 `#connections`，要求操作员资格，并且是管理员或地址含目标参数 |
| `platform/pages/Environments.vue` | [settings/environments/index.vue](../../apps/web/src/modules/settings/environments/index.vue) | 常规 `#environments`，要求编辑资格 |
| `platform/pages/Platform.vue` | [settings/platform/index.vue](../../apps/web/src/modules/settings/platform/index.vue) | 常规 `#platform`，要求操作员资格 |
| `platform/pages/RuntimeCatalog.vue` | [settings/runtime-catalog/index.vue](../../apps/web/src/modules/settings/runtime-catalog/index.vue) | 授权 `#agents`、`#environments`，要求 `configure` |
| `teams/pages/Team.vue` | [settings/team/index.vue](../../apps/web/src/modules/settings/team/index.vue) | 常规 `#team` |
| `identity/pages/Access.vue` | [settings/access/index.vue](../../apps/web/src/modules/settings/access/index.vue) | `gate` 控制登录和加入，保留启动分支，不新增地址 |

原 `app/App.vue` 内联的常规 `#use/...` 独立为 [workbench/agent/pages/use/index.vue](../../apps/web/src/modules/workbench/agent/pages/use/index.vue)。保留已发布版本检查，通过 [workbench/chat/ui.ts](../../apps/web/src/modules/workbench/chat/ui.ts) 复用对话组件。

导航选中项沿用 `directory → agents`、`changes → runs`、`connections → models`、`use → chat`。对象和团队参数见[地址解析](../../apps/web/src/router/navigation.ts)，会话参数见[对话工作台](../../apps/web/src/modules/workbench/chat/index.vue)。

## 无独立页面的功能

下列 5 个模块只保留业务组件和公开入口，不创建菜单、空页面或占位路由。

| 原功能 | 现模块 | 保留的职责 |
| --- | --- | --- |
| `inbox` | [workbench/inbox/](../../apps/web/src/modules/workbench/inbox/) | 待办列表、徽标和交接组件 |
| `authoring` | [resources/authoring/](../../apps/web/src/modules/resources/authoring/) | 供 MCP 和技能编写使用的草稿组件 |
| `governance` | [management/governance/](../../apps/web/src/modules/management/governance/) | 影响确认、导出策略和留存面板 |
| `verification` | [management/verification/](../../apps/web/src/modules/management/verification/) | 对话中的核验面板 |
| `recovery` | [management/recovery/](../../apps/web/src/modules/management/recovery/) | 恢复结果和交接组件 |

## 模块内部与调用方

- [Agent 编辑页](../../apps/web/src/modules/workbench/agent/pages/editor/index.vue)私有的 [AgentBasics](../../apps/web/src/modules/workbench/agent/pages/editor/components/AgentBasics/index.vue) 和 [useAgentDraft](../../apps/web/src/modules/workbench/agent/pages/editor/composables/useAgentDraft.ts) 跟随子页。编辑与发布复用的 [ConfigDiff](../../apps/web/src/modules/workbench/agent/components/ConfigDiff/index.vue) 留在模块根层，审核页通过 [ui.ts](../../apps/web/src/modules/workbench/agent/ui.ts) 引用。
- 原 `operations/ui.ts` 的 `approvalArgs` 和 `receiptNotice` 由 [management/business/public.ts](../../apps/web/src/modules/management/business/public.ts) 导出。业务组件仍通过 [management/business/ui.ts](../../apps/web/src/modules/management/business/ui.ts) 导出。
- 原 `agents/api.ts` 的下架和删除操作由 [api.ts](../../apps/web/src/modules/workbench/agent/api.ts) 声明。[withdrawAgent](../../apps/web/src/modules/workbench/agent/client.ts) 组装修订号并调用接口，[列表页](../../apps/web/src/modules/workbench/agent/index.vue) 提示结果。知识库的两套请求分别保留[原有契约](directories.md)。

## 回归检查

- [路由集成测试](../../apps/web/tests/integration/router/routes.integration.ts) 加载真实模块声明，核对菜单、同址权限隔离、重复注册、深链和草稿保护。[架构测试](../../tests/architecture/module-boundaries.test.ts) 检查模块入口、子页私有引用、公共层依赖和禁用原因提示。
- 变更入口后执行[工作台验证](../../apps/web/AGENTS.md)。涉及外部调用方时，核对[技能包](../../tests/contract/skill-package.integration.ts)、[工作簿](../../tests/contract/workbook.integration.ts)、[本地模型](../../tests/local/model.integration.ts)和[企业知识库](../../tests/platform-ui/library.test.mjs)用例。
