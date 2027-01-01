# Mira Hono 后端目录与工程规范

开发与评审同时遵循 [外部工程基准与覆写](../../.agents/rules/standards.md) 和 [Mira 跨端红线](../../.agents/rules/invariants.md)。路径相对 `apps/api-hono/`。

## 开放阶段与边界

- **实际入口**　[启动程序](src/bootstrap/main.ts)无安装配置时仅提供 `GET /healthz`。指定 `MIRA_PLATFORM_CONFIG` 或 `MIRA_PLATFORM_DB` 时走 [DB03 独立装配](src/bootstrap/platform.ts)，配置错误拒绝启动。只为已安装能力开放路由。
- **业务与数据访问**　执行[数据访问对象规范](../../.agents/rules/data-access.md)。领域只接收只读的类型化查询、命令与结果对象。存储适配器复用 [core/database.ts](src/modules/core/database.ts) 及事务，校验空值、整数范围和投影。驱动、行对象、绑定顺序、旧命名语句不得进入新业务代码。
  - 按 `src/modules/<领域>/` 组织业务，跨模块仅从 `public.ts` 具名导入；Hono 与 Node 适配器限定在 `src/http/` 和 `src/bootstrap/`，业务逻辑独立于 `Context`；
  - 公共类型和校验取自 `@mira/contracts`、`@mira/skills`。运行许可签名来自 `@mira/server/runtime-grant`，禁止导入执行节点实现。模型调用采用 Vercel AI SDK Core，严守权限、预留与脱敏审计边界。
  - 从空库独立运行 DB03，按[共用能力依赖图](../../spec/control/capabilities.json)校验配置，**严禁向 `apps/api-java` 转发未实现路由或与 Java 共写同一数据库**；双端通过同一组正反例回归防漂移。

[业务装配](src/bootstrap/platform.ts)按启用能力注入领域接口。按[仓储归属](../../.agents/rules/data-access.md#ownership)将生成文件放在 `src/modules/<模块>/store.generated.ts`。领域服务只将[绑定执行接口](src/modules/core/statements.ts)传给本模块仓储，以私有字段持有实例。跨模块只能调用领域方法，`public.ts` 禁止借助别名或中转文件导出仓储。公共结果类型见[只读投影](src/modules/core/views.generated.ts)。

## 基础文件归属

| 文件 | 职责 |
| --- | --- |
| [src/bootstrap/main.ts](src/bootstrap/main.ts) | 读取环境参数、绑定回环地址与优雅停机（默认端口 4311，`MIRA_HONO_PORT=0` 随机分配） |
| [src/http/app.ts](src/http/app.ts) | 导出 `createApp()`，注册中间件与路由；导入模块不启动监听，不依赖 `bootstrap/` |
| [src/http/app.test.ts](src/http/app.test.ts) | 使用 `app.request()` 校验响应与路由隔离，无需外部服务 |

## 验证

```sh
npm run typecheck -w @mira/api-hono
npm run test:hono
npm run build -w @mira/api-hono
npm run test:architecture
```

涉及 DB03 业务、存储或契约变更时，另须通过 `npm run platform:verify` 与 `npm run authorization:verify` 独立对照，核对 [DB03 清单](../../spec/control/manifest.json) 的空库、同版重开与受信恢复结果。
