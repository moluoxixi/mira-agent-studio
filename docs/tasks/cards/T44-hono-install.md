# T44 · Hono 独立空库、登录与业务空间

正式解锁后，关闭 Java 仍可从全新 Hono 安装登录、操作空间并响应撤权。

| 交付范围 | Hono · 身份 |
| --- | --- |
| 前置业务依赖 | `T43` |
| 准入条件 | 仅在 Java 签收、Hono 正式业务另行启动后执行。此前只保留 `GET /healthz`。 |

**必读**　[交付规则](../README.md#rules) · [01-工程与模块](../../设计/技术设计/01-工程与模块/README.md) · [双后端一致性与防漂移](../../设计/评审稿/双后端一致性与防漂移.md#baseline) · [企业接入数据库设计](../../设计/评审稿/企业接入数据库设计.md#migration) · [统一权限系统与接入契约](../../设计/统一权限系统与接入契约.md) · [业务空间与成员消息](../../设计/业务空间与成员消息.md) · [工程规范](../../../AGENTS.md)

## 代码落点与分工

[Hono 工程规范](../../../apps/api-hono/AGENTS.md) · [外部工程基准](../../../.agents/rules/standards.md)。[独立启动](../../../apps/api-hono/src/bootstrap/main.ts)按[安装配置](../../../apps/api-hono/src/bootstrap/platform.ts)装配[数据库与迁移](../../../apps/api-hono/src/modules/core/public.ts)、[登录与空间](../../../apps/api-hono/src/modules/access/public.ts)和 [HTTP 接口](../../../apps/api-hono/src/http/platform.ts)。[安装夹具](../../../tests/platform/db03-fixture.mjs)按进程核实所选端，复跑[升级与写锁](../../../tests/platform/db03-core.test.mjs)、[双租户登录](../../../tests/platform/db03-identity.test.mjs)及[空间事件](../../../tests/platform/db03-spaces.test.mjs)。

## 存储、接口与约束

- 复跑 T00–T03、T20、T32 的公共样本，独立使用已批准的 DB03 清单、写锁与见证。保留 `GET /healthz`，Hono 对象仅存在于 HTTP 和启动层，跨模块走 `public.ts`。
- 独立端点受本地会话、租户和预期修订约束。平台夹具必须实际启动所选后端并记录该进程身份，禁止把名称改成 Hono 后继续启动 Java。

## 必测正反例

关联验收　[BA01–14](../01-identity-and-space.md#ba01) · [EA01–22](../01-identity-and-space.md#ea01) · [DA01](../../设计/评审稿/数据库验收场景.md#da01)

1. 空库、重开、企业回调、B/C 档准入、SP-1 与手动切换、失效深链拒绝和退出分别与固定预期比。
2. 关闭 Java、移走其数据库配置仍可办理。另一安装的票、变更摘要、双写、未实现路由转发和旧策略复权均拒。

## 完成定义

```sh
set -e
npm run typecheck -w @mira/api-hono && npm run test:hono && npm run build -w @mira/api-hono
mvn -f apps/api-java/pom.xml test
npm run platform:verify
npm run authorization:verify
npm run test:architecture
```

**范围外与回退**　不一次性开放其余业务。缺能力时标未实现，停用新安装不把活跃任务交给 Java。
