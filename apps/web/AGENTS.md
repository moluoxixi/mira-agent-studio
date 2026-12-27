# Mira 工作台目录与工程规范

开发与评审同时遵循 [外部工程基准与覆写](../../.agents/rules/standards.md) 和 [Mira 跨端红线](../../.agents/rules/invariants.md)。以下路径相对 `apps/web/`。新需求统一按企业接入与 6 组管理菜单落地，不向旧常规团队模式新增入口。

## 目录结构

`src/` 根仅放 [main.ts](src/main.ts)（注册组件、收集路由、挂载）和 [App.vue](src/App.vue)（按会话与页面选择布局）。[工作台布局](src/layouts/Workbench/index.vue)承载导航、面包屑与页面容器。

业务模块路径统一为 `src/modules/<业务组>/<模块>/`（`workbench` / `resources` / `management` / `settings`），全小写英文与连字符；组件/布局用 PascalCase，组合函数用 `useXxx.ts`，统一 `<script setup lang="ts">`。每个模块按需维护 `index.vue`、`route.ts`、`permission.ts`、`api.ts`、`client.ts`、`public.ts`、`ui.ts`、`components/`、`composables/` 与 `pages/<子页>/`。

## 模块边界与注册

- **单向依赖与公开入口**：`api.ts` 声明端点，`client.ts` 封装具名调用与返回值契约校验（不弹窗、不控制路由）。跨端类型走 `@mira/contracts`，纯领域计算走 `@mira/domain`；工作台严禁导入后端源码、Node 内置模块或 `@mira/runner`。跨模块只从对方根 `public.ts` 或 `ui.ts` 具名导入，禁止 `export *`。公共层（`components/`、`composables/`、`router/`、`permissions/`、`utils/`、`types/`、`constants/`、`styles/`、`assets/`）不回引布局或业务模块。
- **声明式路由与权限**：[main.ts](src/main.ts) 自动收集 `src/modules/*/*/route.ts` 声明，`load` 必须延迟动态导入；[路由表](src/router/routes.ts) 按身份模式与 `allow` 裁决，无权入口隐藏且深链直达重新鉴权；空管理分组自动隐藏；前端显隐绝不替代服务端鉴权。
- **登录门控与弹窗**：未登录状态由 `gate` 进入 [access/index.vue](src/modules/settings/access/index.vue) 引导企业 OIDC 登录（不新增本地密码注册或团队邀请入口）。业务弹窗在模块 `ui.ts` 中通过 [lazyView](src/router/lazyView.ts) 声明并由 [Dialogs.vue](src/layouts/Workbench/Dialogs.vue) 挂载。
- **单一事实状态**：[地址解析与离开保护](src/router/navigation.ts)、[会话状态](src/composables/useSession.ts)、[工作区切换](src/composables/useWorkspace.ts) 与 [共享请求](src/utils/request/session.ts) 各维护唯一实例，新页面统一复用。

## 交互、安全与可访问性

- **异步竞态与防重**：切换账号、空间或筛选条件时取消旧请求或用 [useLatest](src/composables/useLatest.ts) 抛弃迟到响应；提交结果未知时按原操作号回查，严禁静默重发；未保存表单切换上下文先确认，取消则原地保留。
- **XSS 与外部输出**：模板严禁 `v-html`；用户输入与模型输出默认文本渲染；个人网页预览/编辑必须在独立沙箱 iframe 与严格 CSP 隔离源下运行。
- **禁用原因可感知**：业务模板严禁直接给原生控件写 `disabled`（由 `tests/architecture/module-boundaries.test.ts` 强制拦截）。按钮统一使用 [BaseButton](src/components/BaseButton/index.vue)（`:why` 说明原因与恢复条件）；其他禁用控件必须封装为可鼠标悬停、可键盘聚焦的外层 Tooltip 公共组件并同步补测与更新架构检查。

## 验证

```sh
npm run typecheck -w @mira/web
npm run test:web
npm run build -w @mira/web
npm run test:architecture
```

单测就近放 `*.test.ts`，跨组件/路由交互测试放 `tests/integration/<功能>/*.integration.ts`。有设计稿或参考页时附同状态左右对比截图与焦点/异常核验记录。
