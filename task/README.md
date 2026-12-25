# Mira AI 可执行任务总览（阿里云沙箱延后 · 其余全量）

> **给 AI 派单方式**：`task/cards/` 下每一份 `Txx-*.md` 都是**自包含的工程成品任务卡**（已写明精确文件落点、DB03 表与字段、HTTP/协议契约、反例测试与验收命令）。每次开一个 AI 会话，直接丢给它对应卡片文件即可独立交付成品，例如：
> `请严格按 task/cards/T01-db03-and-oidc-login.md 执行，完成后按文末 DoD 命令自验并汇报证据。`

## 一、范围与约束（已确认）

- **全量覆盖（18 张正式主线卡 `T01–T18`）**：
  - DB03 空库底座 + 企业 OIDC / IAM-2 登录 + 业务空间（手动/SP-1）+ 工作台 6 组管理菜单收敛
  - 模型目录/隔离试连/系统连接 + 知识库租户单源（RAGFlow / Dify / FastGPT）+ Soul & Skills 文件树与受控分发
  - 独立 MCP 统一授权网关 + **I6 适配与默认 `C`（按业务系统）/ 高敏 `A` 复用 + 4 笔鉴权账本** + 受控写入原单回执防重
  - Agent 多草稿/多正式版并行 + `requireTests`/必过题发布门禁 + 跨空间共享/百人试点/选版路由
  - 正式对话/双租约/SSE 补读/13 份原件分批准备单 + A→B 协作/环检测/A2A + 数字员工全生命周期
  - 回答质量与逐行数据核验/预算唯一结算/脱敏审计/受信备份恢复 + 个人网页私有预览与云端 AI 在线编辑看板
  - **OpenSandbox Fast Sandbox（E3 Codex / E4 DSH）跨节点恢复** + **`apps/api-hono` 正式业务与双端防漂移全栈验收**
- **唯一延后项（1 张延后卡 `T19`）**：**阿里云 Agent Sandbox 极速版 + AgenticFS** 已单独拆出为 [T19](cards/T19-deferred-aliyun-sandbox.md)，**不阻塞 `T01–T18` 任何开发与上线验收**。
- **所有 AI 卡共享红线**：严禁从本地直接 `git push`；严禁引入已废弃的 `team_id` / `m_team` / NestJS HTTP 入口；所有变更须过 `npm run test:architecture` 及各端验收命令。

---

## 二、波次排期与多 AI 并行指南

```mermaid
flowchart LR
  W1["波次 1：T01 底座与 OIDC"]
  W2["波次 2 并行：T02 空间 · T03 菜单 · T04 模型连接 · T06 Soul/Skills · T07 MCP双入口"]
  W3["波次 3 并行：T05 知识库 · T08 默认C复用4笔账 · T09 受控写入原单"]
  W4["波次 4 并行：T10 Agent多版门禁 → T11 跨空间试点"]
  W5["波次 5 并行：T12 对话SSE与13原件 → T13 协作A2A"]
  W6["波次 6 并行：T14 数字员工 · T15 质量预算审计 · T16 个人网页AI看板 · T17 Fast跨节点恢复"]
  W7["波次 7 收口：T18 Hono第二后端与全栈双端验收"]
  D["延后独立：T19 阿里云极速版沙箱"]

  W1 --> W2 --> W3 --> W4 --> W5 --> W6 --> W7
  W6 -. "云账号就绪后随时启动" .-> D
```

- **第一批（必先跑通）**：先派 **`T01`** 验证风险最大的底座（Java 脱离旧 NestJS 从 DB03 空库启动 + OIDC 登录）。
- **第二批（最多 5 个 AI 同时并行）**：`T01` 合入后，**`T02`、`T03`、`T04`、`T06`、`T07`** 各自落在不同模块（注意仅 `T02`/`T03` 共享前端路由表 `apps/web/src/router/`，错开合入即可）。
- **第三批（并行）**：`T04` 完即启 **`T05`**（知识库）；`T07` 完顺序推进 **`T08`**（默认 `C` 复用与 4 笔账）→ **`T09`**（写独占与原单防重）。
- **第四、五批**：`T02+T04+T05+T06` 完即启 **`T10`** → **`T11`** → **`T12`** → **`T13`**。
- **第六批（最多 4 个 AI 同时并行）**：**`T14`**（数字员工）、**`T15`**（质量/预算/审计/灾备）、**`T16`**（个人网页与 AI 看板）、**`T17`**（OpenSandbox Fast 跨节点恢复）**全部可并行交付**！
- **第七批（全栈双端收口）**：Java 全业务定型后派 **`T18`** 交付 `apps/api-hono` 正式业务与双端防漂移总验收。

---

## 三、全量 19 张 AI 任务卡索引（无循环依赖）

| 编号 | 状态 | 任务卡（直接丢给 AI） | 目标端 | 前置依赖 | 写冲突提示 |
| --- | --- | --- | --- | --- | --- |
| `T01` | 正式 | [空库 DB03 核心底座与企业 OIDC 登录闭环](cards/T01-db03-and-oidc-login.md) | `platform/v1` · `api-java` · `identity` · `web` | 无 | `Database.java`、`Main.java`、`manifest.json` |
| `T02` | 正式 | [业务空间二选一模式（手动 / SP-1）与成员角色管理](cards/T02-business-spaces-and-sp1.md) | `platform/v1` · `api-java` · `web` | `T01` | 与 `T03` 轻度共用 `apps/web/src/router/` |
| `T03` | 正式 | [工作台 6 组管理菜单收敛与深链权限隔离](cards/T03-workbench-menu-and-settings.md) | `web` · `api-java` | `T01` | 与 `T02` 轻度共用 `apps/web/src/router/` |
| `T04` | 正式 | [系统连接修订、模型目录管理与隔离真实试连](cards/T04-models-and-connections.md) | `platform/v1` · `api-java` · `web` | `T01` | 独立 `settings/{models,connections}` |
| `T05` | 正式 | [知识库租户单源锁定、适配包检索与文档分页阅读](cards/T05-knowledge-single-source.md) | `platform/v1` · `api-java` · `web` | `T01`, `T04` | 独立 `Knowledge*.java`、`resources/knowledge` |
| `T06` | 正式 | [Soul 模板管理与 Skills 多版本文件树及受控分发](cards/T06-soul-and-skills.md) | `platform/v1` · `api-java` · `domain` · `web` | `T01`, `T02` | 独立 `resources/{prompts,skills,catalog}` |
| `T07` | 正式 | [独立 MCP 网关双入口验权、工具独立开放与字段投影](cards/T07-mcp-gateway-dual-entry.md) | `gateway` · `stock-mcp` · `api-java` · `web` | `T01` | 独立 `services/gateway/`，可与 `T02–T06` 并行 |
| `T08` | 正式 | [I6 业务 Token 适配、默认 C / 高敏 A 复用、并发合并与 4 笔账](cards/T08-token-reuse-default-c-and-ledger.md) | `gateway` · `web` | `T07` | 顺序接续 `T07` |
| `T09` | 正式 | [受控写入、可信意图确认、企业审批与原单回执防重闭环](cards/T09-controlled-writes-and-receipts.md) | `gateway` · `portal` · `stock-mcp` · `api-java` · `web` | `T07`, `T08` | 与 `T15` 轻度共享任务详情区 |
| `T10` | 正式 | [Agent 多草稿/多正式版并行、测试集与 requireTests 发布门禁](cards/T10-agent-multiversion-and-gates.md) | `platform/v1` · `api-java` · `domain` · `web` | `T02`, `T04`, `T05`, `T06` | `workbench/agent/` 与发布表 |
| `T11` | 正式 | [跨空间资源授权、本地接收、百人试点与多版本选版路由](cards/T11-cross-space-and-version-routing.md) | `platform/v1` · `api-java` · `web` | `T07`, `T10` | 顺序接续 `T10` |
| `T12` | 正式 | [正式对话、任务双租约编排、SSE 断线补读与 13 份原件分批准备单](cards/T12-chat-jobs-sse-and-intake.md) | `platform/v1` · `api-java` · `contracts` · `web` | `T04`, `T05`, `T09`, `T11` | `Conversations.java`、`workbench/{chat,tasks}` |
| `T13` | 正式 | [协作 Agent（A→B 双版本边）、循环检测与 A2A 入站/出站委托](cards/T13-collaboration-and-a2a.md) | `platform/v1` · `api-java` · `api/protocols` · `web` | `T11`, `T12` | 顺序接续 `T12` |
| `T14` | 正式 | [数字员工全生命周期：工号、试岗上岗、长期记忆、周期计划与派工](cards/T14-digital-staff-lifecycle.md) | `platform/v1` · `api-java` · `domain` · `web` | `T09`, `T11`, `T12` | 独立 `workbench/staff/`，可与 `T15–T17` 并行 |
| `T15` | 正式 | [回答质量与逐行数据核验、用量预算唯一结算、审计日志与灾备恢复](cards/T15-quality-billing-audit-and-recovery.md) | `platform/v1` · `api-java` · `web` · `scripts` | `T09`, `T10`, `T12` | 独立 `management/{quality,verification,usage,logs,governance,recovery}` |
| `T16` | 正式 | [个人网页私有预览、空间发布与云端 AI 在线编辑库存看板](cards/T16-personal-web-and-ai-dashboard.md) | `platform/v1` · `api-java` · `gateway` · `web` | `T07`, `T11`, `T12` | 独立 `sites` 域与 `142–145` 表 |
| `T17` | 正式 | [OpenSandbox Fast Sandbox 跨节点恢复与固定目录零 Token 契约](cards/T17-opensandbox-fast-and-recovery.md) | `runner` · `executor` · `deploy/sandbox` · `api-java` · `web` | `T04`, `T09`, `T12` | 独立 `packages/runner/`、`apps/executor/` |
| `T18` | 正式 | [apps/api-hono 正式业务交付、双端防漂移与全栈发布验收](cards/T18-hono-backend-and-full-e2e.md) | `api-hono` · `web` · `tests/{platform,authorization}` | `T01`–`T17` | 独立 `apps/api-hono/` 与双端验收夹具 |
| `T19` | **延后** | [【延后】阿里云 Agent Sandbox 极速版（浅休眠短留与 AgenticFS）](cards/T19-deferred-aliyun-sandbox.md) | `runner` · `executor` · `api-java` · `web` | `T04`, `T09`, `T17` | 不阻塞主线，等云侧账号/VPC 与实联通知 |

---

## 四、分领域目录（兼容设计文档跳转）

- [01 底座、身份、空间与基础资源](01-identity-and-space.md)（`T01–T06`, `T18`）
- [02 独立 MCP 授权网关与默认 C 复用](02-mcp-gateway-and-reuse.md)（`T07–T09`）
- [03 Agent 多版本、对话协作、数字员工与治理](03-agent-versions-and-sharing.md)（`T10–T16`）
- [04 OpenSandbox Fast 跨节点恢复与阿里云延后项](04-sandbox-and-recovery.md)（`T17`, `T19`）
