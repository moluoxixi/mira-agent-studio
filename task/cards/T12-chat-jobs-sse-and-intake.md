# T12 · 正式对话、任务双租约编排、SSE 断线补读与 13 份原件分批准备单

> **用法**：直接交给 AI 编码代理执行。严禁本地 `git push`。

| 字段 | 内容 |
| --- | --- |
| 编号 / 阶段 | `T12` · 第四批（依赖 `T04`, `T05`, `T09`, `T11`） |
| 目标端 | `platform/v1/` · `apps/api-java` · `packages/contracts` · `apps/web` (`workbench/{chat,tasks}`) |
| 前置业务依赖 | `T04`, `T05`, `T09`, `T11` |
| 共用文件写锁 | `apps/api-java/.../Conversations.java`、`RuntimeJobs.java`、`apps/web/src/modules/workbench/{chat,tasks}/` |

## 1. 一句话成品目标

在 `apps/api-java` 与 `apps/web` 完成**正式会话与任务全链路**：原子提交防重 → 控制端租约领取与代次防脑裂 → 模型流式/整段交付 + 活动阶段事件 → **SSE 断线游标补读与轮询降级**（关闭页面后台继续跑，重连按现权补读）→ **13 份原件分两批上传准备单**（逐份核对、缺件暂停、确认处理才建任务）。

## 2. 必读权威文档与工程规范

- 调用链与技术速览：[docs/设计/技术设计/00-项目全景/技术速览.md](../../docs/设计/技术设计/00-项目全景/技术速览.md) · [docs/设计/技术设计/10-对话与任务/README.md](../../docs/设计/技术设计/10-对话与任务/README.md) · [docs/设计/技术设计/21-跨模块调用链/README.md](../../docs/设计/技术设计/21-跨模块调用链/README.md)
- 交互与 13 份原件专项：[docs/设计/交互设计/06-对话与任务/README.md](../../docs/设计/交互设计/06-对话与任务/README.md) · [docs/设计/技术设计/17-文件与数据/README.md](../../docs/设计/技术设计/17-文件与数据/README.md)
- 现有前端流解析参考：[apps/web/src/modules/workbench/tasks/job-stream.ts](../../apps/web/src/modules/workbench/tasks/job-stream.ts)

## 3. 精确代码落点与边界红线

- **SQL 迁移**：DB03 `m_conversation(085)`、`m_session_binding(086)`、`m_job(087)`、`m_job_lease(088)`、`m_job_attempt(090)`、`m_task_step(092)`、`m_job_wait(093)`、`m_task_event(122)`、`m_answer_snapshot(124)`、`m_file_asset(135)`、`m_file_use(137)`，以及启用专项上传 3 张表 **`m_intake(139)`、`m_intake_item(140)`、`m_intake_confirm(141)`**
- **Java 控制面**（`apps/api-java/src/main/java/io/mira/platform/`）：
  - `Conversations.java`、`RuntimeJobs.java`、`JobFacts.java`、`RuntimeTypes.java`
  - 新增 `io.mira.platform.intake`（`Intakes.java`、`IntakeStore.java`）处理 13 份原件分批准备单
- **前端**：`apps/web/src/modules/workbench/chat/`（含准备单两批上传面板、缺件提示、确认处理按钮）与 `apps/web/src/modules/workbench/tasks/`（时间线、进度、SSE 断线重连与降级轮询）
- **红线**：
  1. **原子提交防重**：原始请求按 `(tenant_id, principal, channel, submission_id)` 唯一，先在单事务内同时落库 `085/086/087/090/122(created)` 后才返回任务号与开放 SSE；同键同文幂等回原号，同键异文返回 `409 SUBMISSION_CONFLICT`，缺必填或空标识返回 `400 INVALID_REQUEST`；
  2. **任务租约防脑裂**：`088 m_job_lease` 租期 18 秒、1/4 租期续租；后续尝试递增 `attempt` 与租约代次，旧持有人迟到写回直接拒绝；控制进程重启将遗留运行安全暂停，绝不自动重放未确认业务动作；
  3. **现权交付**：SSE 重连补读、查看详情、复制/下载答案均按**当前权限与撤权水位**复核，流式/整段输出遵循交付限制优先于流式偏好；
  4. **13 份原件专项边界**：每批最多上传 **12 份**（13 份自动分两批保存进准备单），普通聊天与技能包附件限制保持不变；**确认处理前绝不创建正式任务或触发模型/MCP**；缺件状态暂停等待补齐。

## 4. HTTP 接口与 SSE 契约

- `POST /api/v1/conversations/send`：原子登记会话绑定、任务与首条 `created` 事件，返回 `{ conversationId, jobId, attempt, routeSummary }`
- `GET /api/v1/jobs/{jobId}/events?afterSeq=N`（支持 `Last-Event-ID`）：按序推送 `phase / context / text / tool / wait / answer / end` 事件；慢读断开、撤权实时关闭流；提供 `GET /api/v1/jobs/{jobId}/events/poll` 供轮询降级
- `POST /api/v1/jobs/{jobId}/cancel | pause | resume | supplement`
- `POST /api/v1/intakes/create | uploadBatch | verifyItems | confirm`（`uploadBatch` 校验单批 ≤12 份、原件摘要与大小加密保存；`confirm` 核齐必备件后才原子生成正式任务 `087`）

## 5. 必测用例（正例 + 反例）

1. **原子提交与重放**：同 `submission_id` 重复发返回原 `jobId`；同键改内容返 `409`；
2. **租约与抢占**：模拟控制端租约过期被新尝试接管，旧代次写事件/写终态被拒绝；
3. **SSE 断线与撤权**：客户端在第 10 条断开，用 `Last-Event-ID=10` 补齐至终态且无重复/丢序；在流式传输中途触发撤权立即关闭流并拒绝补读；
4. **13 份原件分批准备单**：第 1 批传 12 份 + 第 2 批传第 13 份 → 逐份核对 → 模拟缺 1 份点击确认被拦并进入缺件暂停 → 补齐后确认才建 1 笔正式任务；单批传 13 份直接返回 `400` 拒绝。

## 6. 验收命令与完成定义（DoD）

```sh
mvn -f apps/api-java/pom.xml test
npm run platform:verify
npm run typecheck -w @mira/web && npm run test:web && npm run test:architecture
```

- `tests/platform/conversations.test.mjs`、`runtime-jobs.test.mjs`、`apps/web/src/modules/workbench/tasks/job-stream.test.ts` 与 `tests/integration/tasks/task-detail.integration.ts` 全部通过。

## 7. 范围外约束

- 协作 Agent A→B 与 A2A 委托归 `T13`；OpenSandbox Fast 隔离执行通道与跨节点恢复归 `T17`。
