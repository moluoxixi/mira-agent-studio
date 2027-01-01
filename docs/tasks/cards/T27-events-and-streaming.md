# T27 · 断线补读事件与正文，撤权立即截断

浏览器从第 10 条断线后能补到第 30 条，重连或轮询不会重复答案，也不会取得已撤回内容。

| 交付范围 | Java · Web · 契约 |
| --- | --- |
| 前置业务依赖 | `T12` |
| 准入条件 | 依赖未齐只做隔离样例 |

**必读**　[交付规则](../README.md#rules) · [10-对话与任务](../../设计/技术设计/10-对话与任务/README.md) · [03-前端架构](../../设计/技术设计/03-前端架构/README.md#vue-与-mira-的任务事件) · [06-对话与任务](../../设计/交互设计/06-对话与任务/README.md) · [21-跨模块调用链](../../设计/技术设计/21-跨模块调用链/README.md) · [工程规范](../../../AGENTS.md)

## 代码落点与分工

- [Java 事件入口](../../../apps/api-java/src/main/java/io/mira/platform/http/Events.java)与 [Hono 事件入口](../../../apps/api-hono/src/http/events.ts)按现权提供 SSE 和分页。[Java 快照](../../../apps/api-java/src/main/java/io/mira/platform/jobs/JobEvents.java)和 [Hono 快照](../../../apps/api-hono/src/modules/jobs/events.ts)将正文更新与任务事件序号分开。
- [任务客户端](../../../apps/web/src/modules/workbench/tasks/client.ts)按[事件契约](../../../packages/contracts/src/jobs/platform.ts)核序号，[对话传输](../../../apps/web/src/modules/workbench/chat/transport.ts)接入 `@ai-sdk/vue`，断线后只补读原任务。用[任务用例](../../../tests/platform/db03-jobs.test.mjs)、[断流交互](../../../apps/web/tests/integration/tasks/db03-transport.integration.ts)和[工作台联验](../../../tests/platform-ui/db03-workbench.test.mjs)核对前缀更正、迟到帧与撤权清屏。

## 存储、接口与约束

- `118–122` 管来源与节点流，`123 m_task_event` 的任务序号跨尝试递增，`124/125/163` 保存受控正文、轮次和输入。`164` 仅在获准跨源混排时引入。断流不触发新任务。
- `GET /api/jobs/{job}/events` 同一路径提供 SSE 和分页。工作台分页补读用 `POST /api/v1/jobs/events`。各入口按受信租户和任务核权，路径不带团队段。数字 `Last-Event-ID` 优先于 `after_seq`，过期返回 `reset` 和获准快照。正文按尝试、UTF-16 偏移与更新时间合并，不推进事件号。
- 整段模式仅给阶段，未完成前不交正文。慢读关闭且可按现权补读，撤权终止流及轮询，过期来源标缺口。

## 必测正反例

关联验收　[BA34–35](../01-identity-and-space.md#ba34) · [X22](../03-agent-versions-and-sharing.md#x22) · [DA10](../../设计/评审稿/数据库验收场景.md#da10)

1. 在含表情的回答中断线、前缀改写、旧帧晚到、跨尝试补读，事件各一份，正文与权威快照逐字一致。
2. 并发取消、过期游标、错误订阅者、权限撤回和代理缓冲分别验证，撤权后无正文、下载或重连，关页不撤任务。
3. 长连接仍开着时进入待办理，主动结束本次订阅并回读原任务。详情页编辑时忽略旧帧。T28 的两批材料在同一轮换尝试时，须逐份核对文件编号、顺序和摘要，拒绝混入另一批或使用旧修订。

## 完成定义

```sh
set -e
mvn -f apps/api-java/pom.xml test
npm run platform:verify
npm run test:skills && npm run test:contracts && npm run test:contract
npm run typecheck -w @mira/web && npm run test:web && npm run build -w @mira/web
npm run test:integration
npm run test:architecture
```

**范围外与回退**　不将 SDK 流号或节点确认号充当任务游标。网络异常可转同权分页，禁以重发提问补历史。
