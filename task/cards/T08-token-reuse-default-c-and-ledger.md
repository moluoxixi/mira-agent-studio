# T08 · I6 业务 Token 适配、默认 C / 高敏 A 复用、并发合并与 4 笔鉴权账本

> **用法**：直接交给 AI 编码代理执行。严禁本地 `git push`。

| 字段 | 内容 |
| --- | --- |
| 编号 / 阶段 | `T08` · 第三批（接续 `T07`） |
| 目标端 | `services/gateway/` · `apps/web` (`management/gateway/pages/policy`) |
| 前置业务依赖 | `T07` |
| 共用文件写锁 | `services/gateway/src/adapters.ts`、`credentials.ts`、`rotation.ts`、`config.ts`、`journal.ts` |

## 1. 一句话成品目标

在 `services/gateway` 完整落地 **I6 业务 Token 适配包**、**新建默认 `reuseMode = C`（按业务系统）/ 高敏切 `A`（按工具）** 的独立业务系统复用策略（`200`）、**并发低风险读取票合并（`coalesceReads`）**、**刷新族单代互斥**、**低风险读证据窗口（`evidenceReuseSeconds`）**以及 **4 笔鉴权/取票账本独立计量审计**，彻底解决单次 Agent 高频调用（如 500 次 MCP）的换票风暴且绝不降低安全底线。

## 2. 必读权威文档与工程规范

- 复用与 4 笔账 SSOT：[docs/设计/OIDC与业务Token适配.md](../../docs/设计/OIDC与业务Token适配.md)（第 3–5 节）
- 账本与边界图：[docs/设计/技术设计/07-MCP网关/README.md](../../docs/设计/技术设计/07-MCP网关/README.md)（`05-单次任务多次调用的鉴权与取票账本.svg`）
- 交互页面规范：[docs/设计/企业接入与管理菜单.md](../../docs/设计/企业接入与管理菜单.md) · [docs/设计/交互设计/04-MCP与工具/README.md](../../docs/设计/交互设计/04-MCP与工具/README.md)

## 3. 精确代码落点与边界红线

- **独立网关服务**（`services/gateway/src/`）：
  - `adapters.ts`：I6 内部契约（已有托管凭据 `existing` / 标准 OAuth 授权码 / RFC 8693 令牌交换 / 专用或 OBO / 机器凭据），隔离试连不改正式资格
  - `config.ts`：业务系统级复用策略 `200`（按 `tenant + env + systemRef + entry + identityMode` 唯一生效），与路由契约 `202` 分离修订
  - `credentials.ts`：受控内存候选键与缓存（`readReuseSeconds` 0–300s，命中不续期）、`coalesceReads` 并发读合并（默认关，单实例、单键人数与租户并发上限、独立取消与全退封闭）
  - `rotation.ts`：刷新族按 `(issuer, client, grantFamily, generation)` 跨实例互斥，防止续签竞争误触发补授权弹窗
  - `journal.ts` / `events.ts`：4 笔账物理请求分账计数 + 策略切版/撤权立即隔离旧缓存与在途结果
- **前端**：`apps/web/src/modules/management/gateway/pages/policy/`（「业务系统接入」与「调用审计」四笔账明细）
- **红线**：
  1. **默认值与安全门禁**：新建策略表单**默认预选 `C`（按业务系统）**，但发布 `C` 前必须校验企业与适配包的相容能力证明；未证明、高敏、签发方绑工具或合规要求硬隔离时须显式改选 `A`（按工具）；**彻底拒绝历史 `B` 模式、空值、`readGroup` 与成员列表**；
  2. **四个时钟独立截断**：入口票（≤300s）、本次许可（≤300s 取所有依据最早值减时钟容差）、目标票（企业签发期限）、G 本地读复用（0–300s 固定截止，命中不顺延）；
  3. **严禁缓存最终允许结论**：即使开满 `C` + `coalesceReads` + `evidenceReuseSeconds`，**G 逐笔决策、内部 `api-java` 最终回验、业务端 W 鉴权仍必须逐次执行**（调用 500 次就是 500 次）；
  4. **零落盘明文**：缓存索引仅存于 G 受控内存（摘要键），绝不把访问票、刷新票或可兑换引用落业务库、日志、沙箱或备份。

## 4. 关键契约与候选键规则

- **候选键共同部分**：`tenant + env + trustEpoch + systemRef + resource + audience + issuer + downstreamClient + adapterVerHash + reuseMode + reuseRev + credentialEpoch + keyBinding + entry + identityMode + sourceClient + subject + actorChain + businessGrantRef/Rev + purpose + receiver + normalizedScopes`（规范化集合保留大小写）
- **`A` 模式**：在共同部分上**再加** `serviceId/Ver + toolId/Ver + routeId/Ver`
- **`C` 模式**：签发条件不绑工具时省去上述三项；仍逐笔校验 `052/202`、动作、字段投影与本次参数
- **4 笔账审计字段**（写入 `084` 与指标）：
  1. `decisionCount` & `internalFinalCheckCount`（逐笔不可省）
  2. `downstreamRequestCount`（业务端 W 实收）
  3. `tokenFetchCount` / `cacheHitCount` / `coalesceWaitCount`（I6 物理解析、命中、并发跟随）
  4. `authCheckHttpCount`（I2/I3、RFC 7662 自省物理出站；`evidenceReuseSeconds` 默认 `0`，正值受来源撤权预算 `Δ` 约束，写与高敏读强制在线）

## 5. 必测用例（正例 + 反例）

新增并跑通 `tests/authorization/reuse-ac.test.mjs`、`coalesce.test.mjs`、`evidence-ledger.test.mjs`：
1. **串行 A vs C 对照**：同一用户冷启动依次查 `R1 → R2 → R1`（等范围、读窗口 300s）：
   - `C` 模式：I6 取票 `1` 次、命中 `2` 次；决策/回验/W 均为 `3` 次；
   - `A` 模式：I6 取票 `2` 次、命中 `1` 次；决策/回验/W 均为 `3` 次；
   - `readReuseSeconds = 0`：串行取票 `3` 次、命中 `0` 次；
2. **并发合并压测**：单实例 `R1`/`R2` 各 10 笔并发读（合计 20 笔）用屏障齐入获取阶段：
   - 关合并两模式均取 `20` 次；开合并 `A` 取 `2` 次、`18` 次跟随，`C` 取 `1` 次、`19` 次跟随；业务访问与额度均为 `20`；
   - 模拟首位取消、后加入超时、全员退出（迟到回包不回填、不污染下一轮）；
3. **刷新互斥**：同一代刷新并发到达仅 1 方认领，其余短暂等待或重试，零误弹窗补授权；
4. **4 笔账与证据窗口**：测试 `evidenceReuseSeconds` 在 `Δ` 撤权预算边界精确失效，高敏读/写/撤权后强制在线；
5. **反例**：注入 `B` / `readGroup` / 空模式整份拒；无相容证明发布 `C` 被拒；跨 P/P2/内部安装/不同委托链严禁命中缓存；W 返回 `invalid_token` 后按凭据代次隔离拒用旧票。

## 6. 验收命令与完成定义（DoD）

```sh
npm run authorization:check
npm run typecheck -w @mira/web && npm run test:web && npm run test:architecture
```

- 全部通过，测试输出清晰展示 A/C 串行、20 并发合并与 4 笔账对照计数。

## 7. 范围外约束

- 写操作逐笔独占、意图确认与企业审批回执闭环归 `T09`。
