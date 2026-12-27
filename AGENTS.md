# 项目协作与工程规范

## 一、GitHub 同步硬红线

**严禁从本地仓库直接 `git push` 到 GitHub。**

同步到 GitHub 时，先在仓库外备份本地差异并打出相对 `origin/main` 的纯 `.patch`（含预期根树 SHA 校验），通过 **Ego Browser 中的 Codex「小青蛙」（GitHub 插件）** 创建分支、建 PR 并用 merge commit 合并到 `main`，再由本会话快进本地 `main`、验收并清理。执行同步或接手合并收尾前，必读 [GitHub 同步与合并收尾](.agents/rules/github-sync.md)。

## 二、全局底线与按域导航

改动任何业务、数据、权限、网关或执行逻辑前，必读 [Mira 跨端架构与安全红线](.agents/rules/invariants.md)；上游大厂基准与覆写见 [外部工程基准](.agents/rules/standards.md)；新增/移动文件、调整依赖或安排测试先查 [目录规范](.agents/rules/directories.md)。按改动范围同步读取对应域规范，跨端改动逐端核对。

| 改动范围（触发分支） | 本项目域规范 |
| --- | --- |
| 页面、组件、路由、请求与前端测试 | [工作台规范](apps/web/AGENTS.md) |
| Java 控制面、持久化、供应商接入与 Maven | [Java 后端规范](apps/api-java/AGENTS.md) |
| Hono HTTP 入口、骨架或正式业务 | [Hono 后端规范](apps/api-hono/AGENTS.md) |
| 独立身份、门户、MCP 统一授权网关与仓储示例 | [独立服务与网关规范](services/AGENTS.md) |
| 执行节点、隔离沙箱与运行控制 | [沙箱与执行器规范](packages/runner/AGENTS.md) |
| 共享契约、领域包与 `platform/v1` 迁移 | [目录规范](.agents/rules/directories.md) |
| 系统设计文档、矢量图与 AI 任务卡 | [文档与任务规范](.agents/rules/docs-and-tasks.md) |

## 三、现行运行面边界

- **`apps/api-java`**：当前正式控制面入口（JDK 21 / Maven 3.9，默认 `:58150`）。
- **`apps/api-hono`**：按 [Hono 后端规范](apps/api-hono/AGENTS.md) 在未正式解锁前保持 `GET /healthz` 骨架；解锁后按 DB03 与统一契约独立交付，绝不代理转发给 Java。
- **`apps/api`**：仅保留 TypeScript 业务、存储、外部协议客户端与备份恢复工具；禁止恢复旧 NestJS HTTP 入口，禁止改写历史数据中的 `nest` 标识。

## 四、完成定义（DoD）

每次改动交付前，确保下列对应检查全部退出码 `0`：

1. 调整工作区、引用边界、禁用控件或测试归属 → 根目录运行 `npm run test:architecture`；
2. 变更公共契约 → 同步核对服务端与所有受影响调用方的同一组正反例测试；
3. 按改动域执行各自规范文末的构建、类型检查（零警告）与单测/集成测试；
4. 改动 `docs/设计/` 或 `task/` → 通过零断链扫描及 `绘图.py`、`索引.py`、`成册.py` `--check`。
