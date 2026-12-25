# T03 · 工作台 6 组管理菜单收敛与深链权限隔离

> **用法**：直接交给 AI 编码代理执行。严禁本地 `git push`。

| 字段 | 内容 |
| --- | --- |
| 编号 / 阶段 | `T03` · 第二批（`T01` 完成后启动） |
| 目标端 | `apps/web`（路由、布局、导航、权限与 `settings/` 收敛）· `apps/api-java`（菜单动作权限下发） |
| 前置业务依赖 | `T01` |
| 共用文件写锁 | `apps/web/src/router/routes.ts`、`navigation.ts`、`apps/web/src/layouts/Workbench/index.vue` |

## 1. 一句话成品目标

按目标信息架构将 `apps/web/src/modules/settings/` 现行 7 个子模块与旧侧栏 10 项管理职责完整收敛为 **6 组受权管理菜单**，拆回 `runtime-catalog`、将 `platform` 隔离至部署运维域，并确保所有旧路由深链重验权限、禁用控件遵循可聚焦外层 Tooltip 规范。

## 2. 必读权威文档与工程规范

- 菜单收敛 SSOT：[docs/设计/企业接入与管理菜单.md](../../docs/设计/企业接入与管理菜单.md)
- `settings/` 对照表：[docs/设计/交互设计/11-团队与平台设置/README.md](../../docs/设计/交互设计/11-团队与平台设置/README.md)（第 01 节对照表）
- 前端边界规范：[apps/web/AGENTS.md](../../apps/web/AGENTS.md) · [tests/architecture/module-boundaries.test.ts](../../tests/architecture/module-boundaries.test.ts)

## 3. 精确代码落点与边界红线

- **路由与布局**：`apps/web/src/router/routes.ts`、`navigation.ts`、`apps/web/src/permissions/pages.ts`、`apps/web/src/layouts/Workbench/index.vue`
- **需收敛的 7 个 `settings/` 模块与 10 个旧管理入口**：
  - `settings/runtime-catalog` → 拆回：Agent 中心归「工作台」，运行环境归「资源」与「管理 → 资源配置 → 运行环境」
  - `settings/models` + `settings/connections` → 归「管理 → 资源配置 → 模型管理 / 系统连接」
  - `settings/environments` → 归「资源 → 运行环境」与「管理 → 资源配置 → 运行环境」
  - `settings/team` → 归「管理 → 空间与资源权限」
  - `settings/platform` → 划入独立部署运维入口（`isOperator` 且与租户应用受众隔离，租户管理员无跨企业入口）
  - `management/reviews` → 「管理 → 平台治理 → 发布审核」
  - `management/logs` & `runs(changes)` → 「管理 → 平台治理 → 系统日志 / 操作审计」
  - `management/quality` & `runs` & `usage` → 「管理 → 运营分析 → 回答质量 / 运行记录 / 用量与费用」（配额归「资源配置 → 资源配额」，本人用量归「个人 → 我的用量」）
  - `management/business` → 「任务中心 → 业务回执」（去除本地批准/限额/转派）
  - `management/gateway` → 退役旧联测页，正式入口归「管理 → MCP 网关管理」
- **红线**：
  1. 严格遵守 `tests/architecture/module-boundaries.test.ts`：**禁止**在业务模板里直接给原生 `<button>` / `<input>` 写 `disabled`，一律使用 `BaseButton` (`:why`) 或封装带可聚焦外层 Tooltip 的公共禁用控件；
  2. 跨模块只允许从 `public.ts` / `ui.ts` 具名导入，禁止 `export *`，模板禁用 `v-html`；
  3. 仅在具备至少一项管理动作权限时才显示「管理」入口，无可见子项的分组自动隐藏；**前端隐藏绝不替代后端鉴权**。

## 4. 路由与深链行为契约

| 目标分组 | 子项 | 所需动作标识 |
| --- | --- | --- |
| 企业接入 | 身份与应用准入、空间管理方式、消息状态、接入诊断 | `integration.view / manage`, `space.mode.manage` |
| 空间与资源权限 | 业务空间、成员与角色、来源授权、本地接收 | `space.*`, `resource.audience / share` |
| MCP 网关管理 | 服务与路由、业务系统接入、外部应用策略、调用审计 | `gateway.view / manage / review / audit` |
| 资源配置 | 模型管理、运行环境、系统连接、资源配额 | `model.*`, `environment.manage`, `connection.manage`, `quota.manage` |
| 平台治理 | 发布审核、操作审计、系统日志 | `release.review`, `audit.read`, `log.read` |
| 运营分析 | 回答质量、运行记录、用量与费用 | `quality.read`, `run.read`, `usage.read` |

- **旧深链处理**：访问 `/team`、`/reviews`、`/runs`、`/changes`、`/business`、`/gateway`、`/platform` 等旧地址时，先核当前会话与目标动作权限，有权限则平滑映射至对应新分组并保留面包屑「返回工作台」；无权限或已退役写操作直接提示无权/已退役，绝不静默提交任何请求。
- **单企业 / 切换上下文**：单企业不显示企业切换器；多企业或上下文切换前若存在未保存表单，弹窗提示确认，取消则原地保留；确认后取消在途请求（`useLatest`）、断旧流、清缓存并重拉权限。

## 5. 必测用例（正例 + 反例）

- 更新并扩展 `apps/web/tests/integration/router/routes.integration.ts`：
  1. 普通员工登录：无「管理」入口，直接看到获准助手；直达 `/platform`、`/gateway`、`/models` 被拦截；
  2. 仅具「运营分析」权限的管理员：管理页仅展示「运营分析」一组，其余 5 组完全隐藏；
  3. 仅具部署运维权限（`isOperator`）与租户管理员权限隔离：租户管理员不可访问 `platform` 跨企业运维页；
  4. 禁用控件在鼠标悬停与键盘 `Tab` 聚焦时均可读出原因与恢复条件；
  5. 未保存表单时切换上下文取消可原地保留，确认后迟到旧响应不写回当前状态。

## 6. 验收命令与完成定义（DoD）

```sh
npm run typecheck -w @mira/web
npm run test:web
npm run build -w @mira/web
npm run test:architecture
```

- 4 条命令全部退出码 0；核验构建产物按路由代码分割（lazy load）且零架构边界违规。

## 7. 范围外约束

- 本卡聚焦导航、路由、权限显隐、模块归属与深链重定向，不改动模型试连后端（归 `T04`）和网关业务策略实现（归 `T07–T09`）。
