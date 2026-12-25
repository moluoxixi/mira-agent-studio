# Mira 工作台目录与开发规范

开发或评审时同时遵循 [Vue 3 与 TypeScript 通用规范](../../.agents/rules/common/vue.md)。以下路径相对 `apps/web/`。源码按业务组、模块、子页面三级组织。旧文件与现入口见[迁移对照表](../../.agents/rules/web-migration.md)。

## 目录结构

`src/` 根只放 [main.ts](src/main.ts) 和 [App.vue](src/App.vue) 两个入口文件。前者注册组件、收集路由和权限声明，后者按启动状态和页面选择布局。[工作台布局](src/layouts/Workbench/index.vue) 负责工作台导航、页面容器和跨页上下文。业务表单、编辑草稿和发布流程归所属模块。

模块路径统一为 `src/modules/<业务组>/<模块>/`。工作台操作归 `workbench`，资源管理归 `resources`，业务管理与审计归 `management`，配置与身份归 `settings`。业务组、模块和子页用小写英文，多个单词用连字符。组件和布局目录用 PascalCase，组合函数用 `useXxx.ts`。组件采用 `<script setup lang="ts">`。

以 Agent 中心为例，以下为目录节选。

```text
src/modules/workbench/agent/
├── index.vue                              Agent 列表
├── route.ts                               列表、编辑和使用入口
├── permission.ts                          页面和操作的可见条件
├── api.ts                                 接口与操作声明
├── client.ts                              组装参数、调用接口、校验结果
├── public.ts                              公开函数、类型和数据
├── ui.ts                                  对外提供 ConfigDiff 等组件
├── components/ConfigDiff/index.vue         编辑、发布和审核复用
└── pages/editor/
    ├── index.vue                          编辑器
    ├── components/AgentBasics/index.vue    编辑器私有表单
    └── composables/useAgentDraft.ts        编辑器私有草稿逻辑
```

## 模块边界

- 独立业务入口放模块 `index.vue`。共用资源的子页放 `pages/<子页>/index.vue`，由父模块声明路由、权限和接口。只提供业务组件的模块按需保留公开入口，不为凑结构创建页面或空声明。
- `route.ts` 声明地址、别名、适用模式和延迟加载入口。`permission.ts` 复用现有身份和动作条件。菜单与页面装配共用判断。相同地址在不同授权模式下可有不同实现，禁止通过切换页面实现绕过权限。服务端授权保持独立。
- `api.ts` 描述本模块接口，`client.ts` 封装具名业务调用，交互反馈归调用方。跨端协议先查 `@mira/contracts`，共用业务计算先查 `@mira/domain`。工作台不直接导入后端实现、Node 内置模块或 `@mira/runner`。
- 组件、组合函数和局部样式就近放置，多页复用再提升至所属模块。跨模块只从对方根目录的 `public.ts` 或 `ui.ts` 具名导入。禁止 `export *` 和转发私有页面、请求或状态。布局通过路由声明挂载页面，通过 `ui.ts` 挂载业务弹窗。
- `src/router/` 处理地址解析、跳转和离开保护，`src/permissions/` 处理通用权限判断，`src/utils/request/` 管理请求上下文和传输。公共组件、组合函数、工具、类型、常量、主题和静态资源分别放在 `src/` 下的 `components/`、`composables/`、`utils/`、`types/`、`constants/`、`styles/` 和 `assets/`。公共层不回引业务模块或布局。

## 注册与加载

- [main.ts](src/main.ts) 收集 `src/modules/*/*/route.ts` 默认导出的声明数组。页面组件放在 `load` 的动态导入中。每种授权模式下 `key` 唯一，菜单分组与排序由 `menu` 声明。[路由表](src/router/routes.ts) 先按身份模式选表，再执行 `allow`。`menu.visible` 只决定是否展示菜单。
- 登录和加入团队由 `gate` 选择[访问页](src/modules/settings/access/index.vue)，无独立地址。业务弹窗在模块的 `ui.ts` 中使用 [lazyView](src/router/lazyView.ts) 声明，通过 [Dialogs.vue](src/layouts/Workbench/Dialogs.vue) 挂载。加载失败时保留导航、关闭弹窗和手动刷新入口。
- [地址解析与离开保护](src/router/navigation.ts)、[会话状态](src/composables/useSession.ts)、[工作区切换](src/composables/useWorkspace.ts) 和[共享请求](src/utils/request/session.ts)各自维护一份。新页面复用这些入口。

## 交互与验收

- 切换账号、空间或选中项时取消旧请求，或用 [useLatest](src/composables/useLatest.ts) 忽略旧响应。提交结果未知时按原操作回查。模板禁用 `v-html`。
- 禁用控件用 Tooltip 说明原因和恢复条件。按钮用 [Btn](src/components/BaseButton/index.vue) 的 `:why`。无法接收事件的控件由可悬停、可聚焦的外层承载提示。[架构检查](../../tests/architecture/module-boundaries.test.ts)目前只允许 `BaseButton/index.vue` 直接给原生控件设置 `disabled`。新增其他类型时，在公共组件目录封装控件并补测禁用与提示行为，同步更新架构检查，保留对业务模板的限制。
- 可独立测试的逻辑就近放 `*.test.ts`。页面交互放 `tests/integration/<功能>/*.integration.ts`，如[路由与权限](tests/integration/router/routes.integration.ts)和[编辑草稿](tests/integration/agents/editor-draft.integration.ts)。复用 `tests/helpers/` 中的测试工具。
- 在仓库根目录运行 `npm run typecheck -w @mira/web`、`npm run test:web` 和 `npm run test:architecture`。调整入口或路由时另运行 `npm run build -w @mira/web`，核对延迟加载资源和旧地址直达。人工核验列表键、提示、焦点和失败恢复。有明确设计稿、图片或网页参考时，交付同一状态的左右对比图，左侧原稿、右侧实现。
