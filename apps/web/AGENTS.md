# Mira 工作台目录与工程规范

开发与评审同时遵循 [外部工程基准与覆写](../../.agents/rules/standards.md) 和 [Mira 跨端红线](../../.agents/rules/invariants.md)。以下路径相对 `apps/web/`。工作台只接入当前 DB03 会话，按企业接入与 6 组管理菜单落地。

## 目录结构

`src/` 根仅放 [main.ts](src/main.ts)（注册组件、收集路由、挂载）和 [App.vue](src/App.vue)（校验安装配置并提供失败重试）。[工作台布局](src/layouts/Workbench/Platform.vue)承载导航、面包屑与页面容器。

业务模块路径统一为 `src/modules/<业务组>/<模块>/`（`workbench` / `resources` / `management` / `settings`），全小写英文与连字符；组件/布局用 PascalCase，组合函数用 `useXxx.ts`，统一 `<script setup lang="ts">`。每个模块按需维护 `index.vue`、`route.ts`、`permission.ts`、`api.ts`、`client.ts`、`public.ts`、`ui.ts`、`components/`、`composables/` 与 `pages/<子页>/`。

## 模块边界与注册

- **单向依赖与公开入口**：`api.ts` 声明端点，`client.ts` 封装具名调用与返回值契约校验（不弹窗、不控制路由）。跨端类型走 `@mira/contracts`，Skill 文件和依赖校验走 `@mira/skills`。工作台严禁导入后端源码、Node 内置模块或 `@mira/server`。跨模块只从对方根 `public.ts` 或 `ui.ts` 具名导入，禁止 `export *`。公共层（`components/`、`composables/`、`router/`、`permissions/`、`utils/`、`types/`、`constants/`、`styles/`、`assets/`）不回引布局或业务模块。
- **声明式路由与权限**：[main.ts](src/main.ts) 自动收集 `src/modules/*/*/route.ts` 具名导出的 `platform` 声明，`load` 必须延迟动态导入；[路由表](src/router/routes.ts) 按当前权限、空间及 `detail` 声明核对确切地址，无权入口隐藏且深链直达重新鉴权；空管理分组自动隐藏；前端显隐绝不替代服务端鉴权。
- **登录与页面装配**　未登录状态由[企业登录页](src/modules/settings/access/components/EnterpriseLogin/index.vue)引导企业 OIDC 登录。布局通过模块 `ui.ts` 引入登录页，使用 [lazyView](src/router/lazyView.ts) 按需加载业务页面。
- **单一事实状态**　新页面复用[地址解析与离开保护](src/router/navigation.ts)和[会话、空间切换与共享请求](src/utils/request/platform.ts)。切换空间或退出后，历史记录不能在新范围内重开旧目标。

## 交互、安全与可访问性

- **查询与推荐**　请求只传契约允许的业务筛选、排序枚举、页长与不透明游标，工作台不构造数据库查询。发现、绑定、试跑、发布和调用分别核验。AI 结果先预览差异，保留人工已确认项，旧修订、跨空间或已撤权结果不回填。推荐缺口以获准范围描述，不能提示无发现权的资源名称与数量。

- **异步竞态与防重**：切换账号、空间或筛选条件时取消旧请求或用 [useLatest](src/composables/useLatest.ts) 抛弃迟到响应；提交结果未知时按原操作号回查，严禁静默重发；未保存表单切换上下文先确认，取消则原地保留。
- **XSS 与外部输出**：模板严禁 `v-html`；用户输入与模型输出默认文本渲染；个人网页预览/编辑必须在独立沙箱 iframe 与严格 CSP 隔离源下运行。
- **常规控件**　工作台统一使用 Naive UI，按需具名导入，主题与中文语言包在 [App.vue](src/App.vue) 配置。表格使用 `NTable`，输入与多行文本使用 `NInput`，单选、多选分别使用 `NRadio`、`NCheckbox` 及其组组件。去除首尾空白、数字范围校验和本地文件选择分别复用 [TrimInput](src/components/TrimInput/index.vue)、[BaseNumber](src/components/BaseNumber/index.vue) 和 [FilePicker](src/components/FilePicker/index.vue)。自定义业务内容优先走组件插槽。
- **禁用原因可感知**　按钮统一使用 [Btn](src/components/BaseButton/index.vue)（提交表单写 `attr-type="submit"`），下拉框使用 [BaseSelect](src/components/BaseSelect/index.vue)。用 `:why` 同时说明禁用原因与恢复条件。禁止在业务模板直接写 `disabled`。其他控件需要禁用时复用可悬停、可键盘聚焦的 [ControlHint](src/components/ControlHint/index.vue)，同步补测与更新[架构检查](../../tests/architecture/module-boundaries.test.ts)。

## 验证

```sh
npm run typecheck -w @mira/web
npm run test:web
npm run build -w @mira/web
npm run test:architecture
```

单测就近放 `*.test.ts`，跨组件/路由交互测试放 `tests/integration/<功能>/*.integration.ts`。有设计稿或参考页时附同状态左右对比截图与焦点/异常核验记录。
