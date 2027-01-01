# 项目协作与工程规范

## 一、GitHub 同步硬红线

**严禁从本地仓库直接 `git push` 到 GitHub。**

同步到 GitHub 时，先在仓库外备份本地差异并打出相对 `origin/main` 的纯 `.patch`（含预期根树 SHA 校验），通过 **Ego Browser 中的 Codex「小青蛙」（GitHub 插件）** 创建分支、建 PR 并用 merge commit 合并到 `main`，再由本会话快进本地 `main`、验收并清理。执行同步或接手合并收尾前，必读 [GitHub 同步与合并收尾](.agents/rules/github-sync.md)。

## 二、全局底线与按域导航

改动任何业务、数据、权限、网关或执行逻辑前，必读 [Mira 跨端架构与安全红线](.agents/rules/invariants.md)；上游大厂基准与覆写见 [外部工程基准](.agents/rules/standards.md)；新增/移动文件、调整依赖或安排测试先查 [目录规范](.agents/rules/directories.md)。按改动范围同步读取对应域规范，跨端改动逐端核对。投用前内部契约只保留一套，所有使用方与提供方同批切换，移除无实际用途的兼容路径。涉及数据读写时同步遵守[数据访问对象与 SQL 纪律](.agents/rules/data-access.md)，新业务通过类型化查询、命令和领域仓储访问数据。

| 改动范围（触发分支） | 本项目域规范 |
| --- | --- |
| 页面、组件、路由、请求与前端测试 | [工作台规范](apps/web/AGENTS.md) |
| Java 控制面、持久化、供应商接入与 Maven | [Java 后端规范](apps/api-java/AGENTS.md) |
| Hono HTTP 入口、独立 DB03 安装与业务 | [Hono 后端规范](apps/api-hono/AGENTS.md) |
| 独立身份、门户、MCP 统一授权网关与仓储示例 | [独立服务与网关规范](.agents/rules/services.md) |
| 执行节点、隔离沙箱与运行控制 | [沙箱与执行器规范](apps/executor/AGENTS.md) |
| TypeScript 公共包、工具与 `spec/control` 迁移 | [目录规范](.agents/rules/directories.md) |
| 系统设计文档、矢量图与 AI 任务卡 | [文档与任务规范](.agents/rules/docs-and-tasks.md) |

## 三、现行运行面边界

- **应用归属**　运行入口都在 `apps/`。专用代码、依赖和模块测试随所属应用维护。[公共包](packages/)中的每个源码文件都要有至少两个 TypeScript 应用使用。Java 独立用 Maven 构建。

- **`apps/api-java`**：当前正式控制面入口。使用 JDK 21 与 Maven 3.9。本机工作台脚本默认 `:58150`，直接启动 DB03 时按 `MIRA_PLATFORM_PORT`，未指定时为 `:4310`。
- **`apps/api-hono`**　无安装配置只提供 `GET /healthz`，配置后可独立装配 DB03 并与 Java 分库对照。正式部署按所选安装另验，严禁代理转发给 Java。
- **控制面契约**　两个后端在获取写锁前核对[能力依赖](spec/control/capabilities.json)与[迁移清单](spec/control/manifest.json)。按[安装手册](spec/control/db03.md)独立建库。不得恢复旧 HTTP 入口或改写历史来源标识。
- **领域边界**　按[仓储归属](.agents/rules/data-access.md#ownership)从同一查询定义生成两端私有仓储。跨域只使用显式领域方法，装配时注入，禁止从数据库对象取得其他模块的仓储。

## 四、完成定义（DoD）

每次改动交付前，确保下列对应检查全部退出码 `0`：

1. 调整工作区、引用边界、禁用控件或测试归属 → 根目录运行 `npm run test:architecture`；
2. 变更公共契约 → 同步核对服务端与所有受影响调用方的同一组正反例测试；
3. 按改动域执行各自规范文末的构建、类型检查（零警告）与单测/集成测试；
4. 改动 `docs/设计/` 或 `docs/tasks/` → 通过零断链扫描及 `绘图.py`、`索引.py`、`成册.py` `--check`。 触及两卷正文和打印交付时按[编制说明](docs/设计/编制/README.md)重建并检查打印版。
