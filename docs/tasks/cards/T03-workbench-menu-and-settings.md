# T03 · 按权限显示六组管理菜单并校验深链

员工只看见有权使用的管理功能，正式深链与直接请求接受同一套授权检查，失效地址拒绝访问。

| 交付范围 | Web · Java |
| --- | --- |
| 前置业务依赖 | `T01` |
| 准入条件 | 依赖未齐只做隔离样例 |

**必读**　[交付规则](../README.md#rules) · [企业接入与管理菜单](../../设计/企业接入与管理菜单.md) · [11-团队与平台设置](../../设计/交互设计/11-团队与平台设置/README.md) · [03-前端架构](../../设计/技术设计/03-前端架构/README.md) · [工程规范](../../../AGENTS.md)

## 代码落点与分工

- [入口](../../../apps/web/src/main.ts)收集模块声明，[platformRoutes](../../../apps/web/src/router/routes.ts) 按权限与空间解析菜单和深链，[工作台布局](../../../apps/web/src/layouts/Workbench/Platform.vue)渲染导航。Java 的 [ControlServer](../../../apps/api-java/src/main/java/io/mira/platform/http/ControlServer.java) 和 [Hono 接口层](../../../apps/api-hono/src/http/platform.ts)分别按已启用能力投影会话权限。
- [路由测试](../../../apps/web/src/router/platform.test.ts)核空组和旧书签，[工作台联验](../../../tests/platform-ui/db03-workbench.test.mjs)核静态资源及切换后失权，[架构检查](../../../tests/architecture/module-boundaries.test.ts)核禁用控件。键盘、鼠标和各角色界面仍按下列场景逐项核验。

## 存储、接口与约束

- 依据企业接入菜单表归并十项职责，登录门控独立。助手归工作台，[环境目录](../../../apps/web/src/modules/settings/runtime-catalog/route.ts)归资源，[运行环境](../../../apps/web/src/modules/settings/environments/route.ts)归资源配置。审核与审计归平台治理，业务回执归工作台。MCP 接入与[网关授权](../../../apps/web/src/modules/management/gateway/route.ts)分开。
- 沿用会话动作投影和按模块收集的惰性路由，无新增业务表。`team`、`gateway`、`platform`、`changes` 均按未登记处理。`reviews`、`runs`、`audit` 按当前权限解析。旧书签与入口探测复验见 [T75](T75-web-entry.md)。空组隐藏，未交付页面不开通。
- 禁用按钮用 `BaseButton :why`，其余控件由可悬停、可聚焦的外层 Tooltip 给出原因与恢复条件。切换主体清理旧数据。

## 必测正反例

关联验收　[BA05–06](../01-identity-and-space.md#ba05) · [EA13–18](../01-identity-and-space.md#ea13) · [DA01](../../设计/评审稿/数据库验收场景.md#da01)

1. 普通员工、单项管理员、租户管理员、运维逐一比对分组、面包屑、深链与服务端结果。键盘和鼠标都能读到禁用原因。
2. 撤权或切空间后旧书签、浏览器后退、迟到响应及直调接口均不能泄露旧内容。旧业务批准动作不可执行。

## 完成定义

```sh
set -e
mvn -f apps/api-java/pom.xml test
npm run platform:verify
npm run typecheck -w @mira/web && npm run test:web && npm run build -w @mira/web
npm run test:architecture
```

**范围外与回退**　不实现各菜单下的领域业务。撤回新入口时继续拒绝旧管理动作，不用前端隐藏代替鉴权。
