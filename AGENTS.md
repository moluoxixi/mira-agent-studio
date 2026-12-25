# 项目协作规则

**严禁从本地仓库直接 push 到 GitHub。**

同步到 GitHub 时，将改动打成 patch，交给 Codex 内置浏览器中的 ChatGPT 创建 PR 并合并到 `main`，由本会话验收。

执行上述流程或接手合并后的本地更新、验收与清理前，先阅读并遵循 [GitHub 同步与合并收尾](.agents/rules/github-sync.md)。

## 开发与评审

新增或移动文件、调整依赖、安排测试时，先查 [Mira 项目目录规范](.agents/rules/directories.md)。按改动范围同时读取对应的项目约定和通用规范。跨端改动逐端核对。

| 改动范围 | 本项目目录、依赖与验证 | 可跨项目复用的规范 |
| --- | --- | --- |
| 页面、组件、浏览器请求和交互测试 | [工作台](apps/web/AGENTS.md) | [Vue 3 与 TypeScript](.agents/rules/common/vue.md) |
| Java 服务、持久化和 Maven 构建 | [Java 后端](apps/api-java/AGENTS.md) | [Java 服务](.agents/rules/common/java.md) |
| TypeScript HTTP 入口与存活检查 | [Hono 后端](apps/api-hono/AGENTS.md) | [Hono HTTP 服务](.agents/rules/common/hono.md) |

通用规范按强制项、推荐项和参考资料区分。具体路径、技术版本、开放范围和命令以本项目为准。

- `apps/api-hono` 当前仅保留可运行骨架，方案确定后再实现业务。历史文档中的 NestJS 启动方式和验收记录已停用。
- `apps/api` 仅保留 TypeScript 业务、存储、外部协议客户端及备份恢复工具。不要在这里恢复 HTTP 入口，也不要把旧数据中的 `nest` 标识改写为其他后端。

变更公共协议时，核对调用方和受影响后端的同一组样例。调整工作区、跨模块引用或测试归属后，在根目录运行 `npm run test:architecture`。
