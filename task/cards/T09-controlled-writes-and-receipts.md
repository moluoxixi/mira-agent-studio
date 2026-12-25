# T09 · 受控写入、可信意图确认、企业审批与原单回执防重闭环

> **用法**：直接交给 AI 编码代理执行。严禁本地 `git push`。

| 字段 | 内容 |
| --- | --- |
| 编号 / 阶段 | `T09` · 第三批（接续 `T07`, `T08`） |
| 目标端 | `services/gateway/` · `services/portal/` · `services/stock-mcp/` · `apps/api-java` · `apps/web` (`workbench/tasks`, `management/business`) |
| 前置业务依赖 | `T07`, `T08` |
| 共用文件写锁 | `services/gateway/src/first-use.ts`、`interactions.ts`、`dispatch.ts`、`apps/api-java/.../Approvals.java`、`BusinessTasks.java` |

## 1. 一句话成品目标

打通内部工作台与外部采购门户（`services/portal`）的**高风险受控写入全链路**：可信意图确认 → 写操作默认逐笔独占凭据（`writeReuse=false`）→ 网关唯一原单防重（`160–162`）→ 企业审批与执行回执异步推进 → 断网/丢响应后仅凭原号查单防重发 → I5 撤权/冻结阻断与首次待领材料清理。

## 2. 必读权威文档与工程规范

- 写入、补授权与原单防重：[docs/设计/MCP统一授权网关.md](../../docs/设计/MCP统一授权网关.md) · [docs/设计/OIDC与业务Token适配.md](../../docs/设计/OIDC与业务Token适配.md)（`#first-use-cleanup`、`#dispatch`）
- 交互与状态文案：[docs/设计/企业接入与管理菜单.md](../../docs/设计/企业接入与管理菜单.md) · [docs/设计/交互设计/08-审批与业务回执/README.md](../../docs/设计/交互设计/08-审批与业务回执/README.md)
- 技术设计：[docs/设计/技术设计/14-审批与回执/README.md](../../docs/设计/技术设计/14-审批与回执/README.md)

## 3. 精确代码落点与边界红线

- **独立网关**（`services/gateway/src/`）：`first-use.ts`、`interactions.ts`、`dispatch.ts`、`events.ts`、`journal.ts`（`160` 业务原单、`161` 投递记录、`162` 回执证据、`204` 事件外发队列）
- **外部门户与示例仓储**：`services/portal/src/main.ts`、`client.ts`；`services/stock-mcp/src/main.ts`
- **Java 控制面**（`apps/api-java/src/main/java/io/mira/platform/`）：`Approvals.java`、`BusinessTasks.java`、`PackageReceipts.java`、`AuthorityEvents.java`（接收 `/api/gateway/events` 投递）
- **前端**：`apps/web/src/modules/workbench/tasks/`、`apps/web/src/modules/management/business/`（任务中心：我的任务 / 待我确认 / 等待企业处理 / 待核对 / 业务回执查单；**彻底移除本地批准、业务限额与转派按钮**）
- **红线**：
  1. **写默认逐笔独占**：`writeReuse = false`, `writeReuseSeconds = 0`；每笔提交与撤单必须证明跨实例独占消费，不能证明独占直接禁止开放写动作；
  2. **审批不在 Mira**：Mira 的「本人意图确认」与「平台发布审核」均不能批准一笔企业业务；审批同意（库存仍为 `Q`）≠ 扣库完成（收到正式业务回执才变为 `Q-1`）；
  3. **未知绝不重发**：发送意图提交后若响应丢失/超时/沙箱销毁，只允许进入「结果待核对」并按原操作号只读查单，**严禁**生成新业务键重新扣库；
  4. **回调不发件**：补授权回调仅更新授权状态并将票存入受信首次领取保管区，必须由原客户端显式继续同轮请求、重验现权与原意图后才可发件；
  5. **读写票隔离**：写专用票不可查单，只读票不可提交。

## 4. 用户状态机与原单防重契约

- 统一 8 态展示：`等待本人确认` → `需要补充授权` → `正在办理` → `等待企业审批` → `已批准待执行` → `结果待核对` → `业务已完成` / `办理受阻`
- **内部防重键**：`(tenant_id, install_id, job_id, step_id, sequence)`；**外部防重键**：`(tenant_id, client_id, stable_subject, business_key)` + 规范化参数摘要（同键异文返回 `409`）
- **首次响应丢失找回**：门户可凭当前查单权 + 原业务键 + 摘要只读找回最小信息（原操作号、最小状态与修订），不泄露库存明细或企业单号正文
- **首次待领清理**（`first-use.ts`）：意图重确认、正式终态先到达、本人取消、撤权或到期时，先在 G 本域提交不可再领记录再幂等清理保管方材料

## 5. 必测用例（正例 + 反例）

更新并扩展 `tests/authorization/dispatch.test.mjs`、`approvals.test.mjs`、`interaction.test.mjs`、`portal.test.mjs`、`recovery.test.mjs`、`custody.test.mjs`：
1. 内部任务 + 外部门户分别走完「意图确认 → 提交出库 → 企业审批（仍 Q）→ 仓储执行回执（Q-1）→ 查单」；
2. 模拟首次发件丢响应：重新提交同业务键按原号查单返回已有状态，仓储实际扣库仍仅 1 次；同键改数量返回 `409`；
3. 补授权路径：缺同意返回 `interaction_required` → 本人完成回调 → 仅更新状态不发件 → 原方继续重验现权后成功提交；若意图过期先重确认并清理旧轮待领材料；
4. 终态先到达竞态：回执先于查单到达时自动关闭待发查单并清理待领票；
5. **反例**：写专用票调 `get_outbound` 拒；只读票调 `submit_outbound` 拒；跨实例重用同一独占写票拒；Mira 停机且企业触发 I5 冻结时，门户新写入立即阻断，有独立核对权者仍可按原号只读查单。

## 6. 验收命令与完成定义（DoD）

```sh
npm run authorization:verify
mvn -f apps/api-java/pom.xml test
npm run typecheck -w @mira/web && npm run test:web && npm run test:architecture
```

- 全部通过，且前端确认界面无本地企业审批按钮，8 种状态文案与故障提示完整可演示。

## 7. 范围外约束

- 若某企业需启用 `writeReuse=true`（1–300s 写复用与逐笔交易证明），作为可选开关留接口验证但默认严格关闭；沙箱审批等待释放与恢复归 `T17`。
