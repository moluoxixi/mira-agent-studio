# T13 · 协作 Agent（A→B 双版本边）、循环检测与 A2A 入站/出站委托

> **用法**：直接交给 AI 编码代理执行。严禁本地 `git push`。

| 字段 | 内容 |
| --- | --- |
| 编号 / 阶段 | `T13` · 第四批（依赖 `T11`, `T12`） |
| 目标端 | `platform/v1/` · `apps/api-java` · `apps/api/src/protocols` · `apps/web` (`workbench/agent`, `workbench/tasks`) |
| 前置业务依赖 | `T11`, `T12` |
| 共用文件写锁 | `apps/api-java/.../Conversations.java`、`RuntimeJobs.java` |

## 1. 一句话成品目标

落地**企业内协作 Agent（A 调 B 双版本协作边 `061`）**与 **A2A 入站/出站委托协议（`089/096`）**：强制 A、B 各自使用自身发布版绑定的工具与环境，全程保留原业务主体与受托链，阻断跨版本循环调用（如 `A v1 → B v2 → A v3`），并支持顺序咨询复核与独立子运行状态追踪。

## 2. 必读权威文档与工程规范

- 协作与 A2A 技术设计：[docs/设计/技术设计/12-协作与A2A/README.md](../../docs/设计/技术设计/12-协作与A2A/README.md) · [docs/设计/技术设计/04-Agent与Soul/README.md](../../docs/设计/技术设计/04-Agent与Soul/README.md)（维护影响与循环检测）
- 交互与调用顺序：[docs/设计/交互设计/02-Agent与Soul/README.md](../../docs/设计/交互设计/02-Agent与Soul/README.md) · [docs/设计/交互设计/06-对话与任务/README.md](../../docs/设计/交互设计/06-对话与任务/README.md)
- 现有 A2A 协议参考：[apps/api/src/protocols/a2a.ts](../../apps/api/src/protocols/a2a.ts) · [apps/api/src/protocols/public.ts](../../apps/api/src/protocols/public.ts)

## 3. 精确代码落点与边界红线

- **SQL 迁移**：DB03 `m_collaboration_link(061)`（双版本协作边、允许返回范围、必经/可选标志、顺序要求、终止条件）、`m_delegation(096)`（稳定 `delegation_id`、请求摘要、父子运行与委托链）、`m_inbound_message(089)`（A2A 入站受理）、`m_agent_card(071)`（协作目录卡片）
- **Java 控制面**：新建 `io.mira.platform.collab`（`Collaborations.java`、`A2aInbound.java`、`A2aOutbound.java`、`CycleDetector.java`、`CollabStore.java`）并接入 `Main.java`、`Conversations.java`
- **前端**：Agent 编辑页协作链接配置（选定精确 B 版本、允许传递材料、顺序复核要求）与任务详情页协作子运行时间线（带 `delegated` 标记）
- **红线**：
  1. **保留原主体与受托链**：A 委托 B 时，B 只能使用自己发布版绑定的工具与运行环境，**必须保留原业务主体、发起方与受托链并叠加 B 的限制**，严禁因 B 的作者或岗位有权就改用该身份；
  2. **跨版本环检测**：按**稳定 Agent 身份**判环，`A v1 → B v2 → A v3` 同样构成循环，发布预览与运行时均必须阻断；
  3. **子运行唯一键防重**：父运行先持久化稳定 `delegation_id` + 请求摘要，同 `(tenant, parent_run_id, delegation_id)` 只建一次子运行，同键换内容拒绝；子运行**不重新领取**父任务租约；
  4. **入站与出站边界**：外部 A2A 入站受理为本地独立任务与根运行（绝不伪造本地父运行）；纯出站 A2A 固定目标连接修订 `024`、精确地址与委托证据，**不在本平台为远端创建沙箱**；
  5. **版本解耦**：B 发布新版绝不自动改写 A 的协作链接；必经协作分支权限失效时在外发前阻断，禁止把必需核验降级为可选来绕过写入。

## 4. HTTP / A2A 接口契约

- `POST /api/v1/agents/collab/bind | validateGraph`（配置双版本边并实时做跨版本环检测与依赖权限核查）
- `POST /api/v1/a2a/inbound`：验协作身份、目标精确 Agent 版本、允许查看范围，受理为独立任务并返回任务号与事件订阅句柄（绝不交出上游会话）
- `GET /api/v1/a2a/card/{agentId}/{releaseVer}`：按现权返回 `071` 协作卡片

## 5. 必测用例（正例 + 反例）

1. **A→B 完整协作**：A v1 按顺序要求先咨询 B v2，B 使用自身独立环境与工具返回受限结果，任务事件清晰呈现 `delegated` 阶段与各自运行记录；
2. **跨版本环检测反例**：配置 `A v1 → B v2 → A v3` 在保存/发布与运行期均被 `400/409` 阻断；
3. **身份不升级反例**：普通用户发起 A→B，B 作者有管理员权，验证 B 调工具仍严格按普通用户 + 受托链鉴权；
4. **子运行防重与撤权**：重发相同 `delegation_id` 不建第二个子运行；B 版本撤回或必经分支失权时，A 在外发前阻断；
5. **A2A 入站/出站**：入站独立建根运行，远端取消未知时暂停核对；出站 A2A 确认零本地沙箱创建。

## 6. 验收命令与完成定义（DoD）

```sh
mvn -f apps/api-java/pom.xml test
npm run platform:verify
npm run test:api && npm run typecheck -w @mira/web && npm run test:web && npm run test:architecture
```

- 全部通过，且协作链路测试覆盖环检测、身份不升级与子运行去重。

## 7. 范围外约束

- 数字员工邀请另一数字员工协办归 `T14`；B 等待补授权时双侧沙箱释放与恢复协同归 `T17`。
