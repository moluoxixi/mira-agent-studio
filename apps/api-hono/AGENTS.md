# Mira Hono 后端目录与开发规范

`@mira/api-hono` 目前只提供 `GET /healthz`。在业务方案确定前保持骨架，不接数据库、登录、队列、业务路由或旧服务代理。存活检查只说明进程能响应，不能据此开放工作台流量。

开发或评审时同时遵循 [Hono 与 TypeScript HTTP 通用规范](../../.agents/rules/common/hono.md)，按当前开放范围使用。路径相对 `apps/api-hono/`。

## 当前文件归属

| 文件 | 职责 |
| --- | --- |
| [src/bootstrap/main.ts](src/bootstrap/main.ts) | 读取环境参数，绑定回环地址并负责停止进程。默认端口 4311，`MIRA_HONO_PORT=0` 让系统分配端口 |
| [src/http/app.ts](src/http/app.ts) | 导出 `createApp()`，声明存活路由。导入模块不启动监听，不依赖 `bootstrap/` |
| [src/http/app.test.ts](src/http/app.test.ts) | 就近使用 `app.request()` 验证响应，无需外部服务 |

Hono 与 Node 适配器只在 `src/http/` 和 `src/bootstrap/` 使用。业务方案确定后，如需业务模块，按 `src/modules/<领域>/` 组织，跨模块只从 `public.ts` 具名导入。共用协议从 `@mira/contracts` 获取。目前不预建业务目录。

## 验证

根目录运行 `npm run dev:hono` 开发，`npm run start:hono` 启动。提交前运行 `npm run typecheck -w @mira/api-hono`、`npm run test:hono`、`npm run build -w @mira/api-hono` 和 `npm run test:architecture`。
