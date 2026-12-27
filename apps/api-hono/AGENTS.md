# Mira Hono 后端目录与工程规范

开发与评审同时遵循 [外部工程基准与覆写](../../.agents/rules/standards.md) 和 [Mira 跨端红线](../../.agents/rules/invariants.md)。路径相对 `apps/api-hono/`。

## 开放阶段与边界

- **当前阶段（骨架态）**：在正式启动 Hono 业务交付（如执行 `task/cards/T18-hono-backend-and-full-e2e.md` 或获得明确授权）前，仅保留 `GET /healthz` 存活检查，不预建空业务目录，不接数据库或代理旧服务流量。
- **正式业务解锁后**：
  - 按 `src/modules/<领域>/` 组织业务，跨模块仅从 `public.ts` 具名导入；Hono 与 Node 适配器限定在 `src/http/` 和 `src/bootstrap/`，业务逻辑独立于 `Context`；
  - 复用 `@mira/contracts`、`@mira/domain`、`@mira/runner`，模型调用采用 Vercel AI SDK Core 并严守权限、预留与脱敏审计边界；
  - 从空库独立运行 DB03 与平台 v1 契约，**严禁向 `apps/api-java` 转发未实现路由或与 Java 共写同一数据库**；双端通过同一组正反例回归防漂移。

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

正式业务解锁后，另须通过双端 `npm run platform:verify` 与 `npm run authorization:verify` 对照验收。
