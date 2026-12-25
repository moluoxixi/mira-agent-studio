# Hono 与 TypeScript HTTP 服务工程规范

适用于采用 Hono 的 HTTP 服务。目录、运行环境、开放的路由和构建命令由接入项目指定。只使用锁定版本已支持的 API。

## 强制

- 分开应用组装和进程启动。导入应用模块不监听端口，运行环境适配器负责启动和停止。按匹配顺序注册中间件，鉴权和通用限制应覆盖所有受保护的路由。
- 将外部输入视为 `unknown`。按接口契约校验内容类型、大小、路径、查询、正文和多余字段。身份与租户从可信上下文取得，按操作和资源验权。
- 向业务函数传入已校验的值和显式依赖，HTTP 层负责状态码、响应结构、未知路由和异常。日志只记录必要的追踪信息，排除凭据、请求原文和异常中的敏感值。
- 先定义请求、成功和失败样例，再实现接口。可重试写入明确幂等范围，验证同键同内容重放、同键不同内容冲突、拒绝路径和副作用次数。协议变更核对已有调用方的请求、响应和行为兼容性。

## 推荐

- 按资源组织子路由，通过 `app.route()` 组合。资源专属校验紧邻路由。业务逻辑保持独立于 `Context`。
- 用 `app.request()` 检查状态码、响应头和响应体。监听地址、端口和进程生命周期另做启动验证。

## 参考

路由和测试依据 [Hono 最佳实践](https://hono.dev/docs/guides/best-practices)、[中间件顺序](https://hono.dev/docs/guides/middleware)、[Node 入口](https://hono.dev/docs/getting-started/nodejs) 和 [测试指南](https://hono.dev/docs/guides/testing)。

工程约定参考 [Cloudflare 的 Hono 校验实践](https://github.com/cloudflare/chanfana)、[Google TypeScript 指南](https://google.github.io/styleguide/tsguide.html)、[Google AIP-180](https://google.aip.dev/180) 和 [Microsoft Azure REST API 指南](https://github.com/microsoft/api-guidelines/blob/vNext/azure/Guidelines.md)。
