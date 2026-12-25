# T10 · Agent 多草稿/多正式版并行、测试集与 requireTests 发布门禁

> **用法**：直接交给 AI 编码代理执行。严禁本地 `git push`。

| 字段 | 内容 |
| --- | --- |
| 编号 / 阶段 | `T10` · 第三批（依赖 `T02`, `T04`, `T05`, `T06`） |
| 目标端 | `platform/v1/` · `apps/api-java` · `packages/domain` · `apps/web` (`workbench/agent`, `management/reviews`) |
| 前置业务依赖 | `T02`, `T04`, `T05`, `T06`（业务空间、模型、知识库、Soul/Skills） |
| 共用文件写锁 | `apps/web/src/modules/workbench/agent/`、`apps/api-java/.../AgentWork.java`、`Environments.java` |

## 1. 一句话成品目标

在 `apps/api-java` 与 `apps/web` 实现**同一稳定 Agent 身份下多份并行草稿与多个并行正式版**（如 v1 门店 / v2 区域 / v3 仓储）、独立挂靠 Agent 的**测试集（`072`）与隔离试跑（`146`）**、以及完整的**发布策略门禁（空间级 `requireTests` + 单题 `required` + 交付模式一致校验 + 双人审核与回滚）**。

## 2. 必读权威文档与工程规范

- 版本与候选契约：[docs/设计/技术设计/04-Agent与Soul/README.md](../../docs/设计/技术设计/04-Agent与Soul/README.md)（`#versions`、`#candidate`）
- 交互与多版本图：[docs/设计/交互设计/02-Agent与Soul/README.md](../../docs/设计/交互设计/02-Agent与Soul/README.md)（含 `02-多版本并行与按范围投放.svg`）
- 数据关系：[docs/设计/评审稿/企业接入数据库设计.md](../../docs/设计/评审稿/企业接入数据库设计.md#release-model)
- 现行门禁参考：[apps/api/src/modules/agents/releases.ts](../../apps/api/src/modules/agents/releases.ts)（`captureProof` / `validateProof` 逻辑基准）

## 3. 精确代码落点与边界红线

- **SQL 迁移**：DB03 `m_agent(057)`（含独立草稿表/多稿修订 `draft_id, draft_rev, base_release_ver`）、`m_review_request(058)`（冻结候选、预留版号、审核决定）、`m_agent_release(059)`（不可变发布内容、独立执行状态 `active|stop_new|retired|revoked`）、`m_release_asset(060)`、`m_test_sample(072)`（挂在 `057` 下，带 `check_rev` 与单题 `stamp`）、`m_test_run(146)`（自由试跑与逐题试跑）
- **Java 控制面**：新建/扩展 `io.mira.platform.agents`（`Agents.java`、`AgentDrafts.java`、`AgentTrials.java`、`AgentReleases.java`、`AgentStore.java`）并接入 `Main.java`
- **前端**：
  - `apps/web/src/modules/workbench/agent/`：Agent 中心按稳定身份聚合，进入维护页左侧分「草稿与候选」「已发布版本」，支持基于任意有权版本（如 v1 / v3）并行起稿、差异对比、测试集编辑、隔离试跑、送审与发布
  - `apps/web/src/modules/management/reviews/`（平台治理 → 发布审核 & 发布策略）：按空间配置 `requireTests`、`requireReview`（双人发布，须至少 2 名在岗合格发布人）
- **红线**：
  1. **发布内容与投放分离**：发布生成不可变 `059` 版本号，**绝不自动**将该版开放给任何空间或覆盖现有默认版；
  2. **四态门禁精确一致**（对应 `requireTests` 与单题 `required`）：
     - `requireTests=false` 且无显式 `required=true` 题 → 允许不试跑直接发布（标记「未验证」）；
     - `requireTests=false` 但有显式 `required=true` 题 → 必过题须全跑且 `passed=true`；
     - `requireTests=true` 且无测试题 → 至少 1 次匹配当前草稿 `draft_rev` 与配置指纹 `hash` 的成功自由试跑；
     - `requireTests=true` 且有测试题 → 未显式设 `required=false` 的题均须 `passed=true`；
  3. **交付模式一致**：拟开放流式交付时，不得拿整段回复试跑证明顶替；更改草稿配置/题集/评分规则后，旧试跑证明自动失效返回 `409`；
  4. **试跑隔离**：候选试跑仅使用独立试用许可与隔离资料，禁止借用作者或 v1 正式版许可，禁止产生正式业务写入；
  5. **回滚生成新递增版本号**（如已有 v1–v4 则从 v1 回滚生成 v5），保留来源记录，不恢复旧授权。

## 4. HTTP 接口契约

- `POST /api/v1/agents/list | get | create | draftCreate | draftSave | draftDiff | checksSave`
- `POST /api/v1/agents/trialRun | trialRate`（记录 `draft_id, draft_rev, hash, check_rev, check_id, check_stamp, delivery_mode`）
- `POST /api/v1/agents/freezeCandidate | submitReview | reviewDecide | publish | rollback | changeReleaseState`（状态：`stop_new` / `reopen` / `retire` / `emergency_revoke`）
- `POST /api/v1/spaces/releasePolicy/update`（需 `release.policy`，空间级配置 `requireTests` 与 `requireReview`）

## 5. 必测用例（正例 + 反例）

1. **多稿多版并行**：同一“库存助手”并行维护基于 v1 的修复稿与基于 v3 的开发稿，先后冻结并发布，验证 v5 预留待批期间 v6 可先发布、v5 后发仍用原预留号；
2. **`requireTests` 2×2 门禁全覆盖**：4 种组合逐一断言放行/拦截；
3. **证明失效与模式校验**：改草稿 1 个字段后拿旧 `proof` 发布返 `409`；整段试跑证明申请流式发布被拒；
4. **双人审核与权限隔离**：高影响变更自审返回 `403`；仅运行权用户调 `draftSave`/`draftDiff` 返回 `403`；试跑中发起真实 MCP 写入被拦截；
5. **回滚与撤回**：基于 v1 回滚生成新版本，原 v1–v4 历史不可变。

## 6. 验收命令与完成定义（DoD）

```sh
mvn -f apps/api-java/pom.xml test
npm run platform:verify
npm run typecheck -w @mira/web && npm run test:web && npm run test:architecture
```

- 全部通过；前端 `apps/web/tests/integration/agents/editor-draft.integration.ts` 扩展覆盖多草稿与发布门禁。

## 7. 范围外约束

- 跨空间投放授权、本地接收、试点名单与运行时选版路由归 `T11`。
