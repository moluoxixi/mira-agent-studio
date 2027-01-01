# T75 · 工作台只装配当前页面和正式路由

正常配置直达当前工作台。未准备好、未知响应或失权时显示明确原因，不切换旧界面或猜测目标。

| 本轮状态 | 本地已实现 |
|---|---|
| 牵头 | 工作台与交互 |
| 直接前置 | `T03`、`T44` |
| 关联验收 | [AI26](../05-ai-creation-and-data-access.md#ai26) |

**必读**　[工程规范](../../../AGENTS.md) · [交付规则](../README.md#rules) · [首装取舍](../../设计/方案多维度审核报告.md#single-entry) · [独立安装](../../../spec/control/db03.md) · [工程约束](../../../.agents/rules/standards.md#engineering) · [接口与存储](../../设计/评审稿/能力目录与创作契约.md#commands)

## 代码落点与分工

沿[启动装配](../../../apps/web/src/main.ts)、[根页面](../../../apps/web/src/App.vue)、[探测](../../../apps/web/src/utils/request/platform.ts)、[路由](../../../apps/web/src/router/routes.ts)、[正式布局](../../../apps/web/src/layouts/Workbench/Platform.vue)和各模块导出清理。联动[路由用例](../../../apps/web/src/router/platform.test.ts)和[请求用例](../../../apps/web/src/utils/request/platform.test.ts)。

## 存储、接口与红线

工作台只接收当前 DB03 会话。清理 `legacy` 分支、仅支撑它的导航和订阅、旧接口请求、别名、资源与导出。`changes` 不再映射 `audit`，更新所有有效链接到登记路由。保留当前规则下真实使用的 `/api/action`、`/api/run`、`/api/jobs` 及现权检查。不得按前缀批量删除仍在使用的请求。

## 必测正反例

1. 两端都能从受信配置登录、进入授权工作台、访问审核和审计、编辑草稿、试跑、提交任务、退出。刷新直达已授权的确切页面。验证构建和实际请求均只使用现有正式装配。
2. 返回 404、不可识别的安装、超时和无权分别展示安全提示与恢复动作，不能进入旧工作台。输入废弃团队或联测地址、过时别名、切空间后后退均无旧内容、资源猜测或副作用。

## 完成定义

**本地核对**　已移除旧页面、联测路由、回退开关和无用依赖。刷新可恢复当前授权空间，切换身份或空间时重新核权。[入口探测](../../../apps/web/src/utils/request/platform.test.ts)与[路由用例](../../../apps/web/src/router/platform.test.ts)核对未知安装、超时、失权和旧地址。[工作台联验](../../../tests/platform-ui/db03-workbench.test.mjs)覆盖草稿、试跑、审核、审计、任务和退出。保留正式的 `/api/action`、`/api/run`、`/api/jobs`，核验限本地独立安装。

交导航、入口、监听和构建依赖的前后清单。以[工作台联验](../../../tests/platform-ui/db03-workbench.test.mjs)、[结构约束](../../../tests/architecture/module-boundaries.test.ts)与双端回环记录证明废弃请求为零，保留的行为测试仍被收集。核桌面、窄屏、键盘和错误重试。

```sh
set -e
npm run test:architecture
node tools/database/db03-manifest.mjs
mvn -f apps/api-java/pom.xml test
npm run typecheck -w @mira/api-hono && npm run test:hono && npm run build -w @mira/api-hono
npm run test:contracts && npm run test:skills && npm run test:contract
npm run typecheck -w @mira/web && npm run test:web && npm run build -w @mira/web
npm run platform:verify
npm run authorization:verify
```

**范围外与回退**　不另建一套工作台，不改登录协议或业务审批。异常在当前入口重试，不保留隐藏回退开关。不删除有现行使用者的公共组件。
