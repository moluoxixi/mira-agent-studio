# T07 · 独立 MCP 网关双入口验权、工具独立开放与字段投影

> **用法**：直接交给 AI 编码代理执行。严禁本地 `git push`。

| 字段 | 内容 |
| --- | --- |
| 编号 / 阶段 | `T07` · 第二批（`T01` 完成后可与 `T02`–`T06` **完全并行**） |
| 目标端 | `services/gateway/` · `services/stock-mcp/` · `apps/api-java`（内部回验端点） · `apps/web` (`management/gateway`, `resources/mcp`) |
| 前置业务依赖 | `T01` |
| 共用文件写锁 | `services/gateway/src/mcp.ts`、`config.ts`、`dispatch.ts`、`internal.ts`、`provider.ts` |

## 1. 一句话成品目标

升级并完善独立部署、独立建库（DB03 网关 14 项）的 **`services/gateway`**，使**工具发布与授权彻底按具体工具标识/版本独立控制**（如同一仓储 `stock.read` 下拆出 `stock_lookup` 库存详情与 `stock_availability` 商品可用量并强制字段投影），实现**内部任务入口与外部应用入口分开验权**，并在 **Mira 后端全部停机时外部应用仍可独立完成工具发现与只读查询**。

## 2. 必读权威文档与工程规范

- 网关契约 SSOT：[docs/设计/MCP统一授权网关.md](../../docs/设计/MCP统一授权网关.md)
- 技术流程与双入口图：[docs/设计/技术设计/07-MCP网关/README.md](../../docs/设计/技术设计/07-MCP网关/README.md)（含 `06-四层授权边界全景.svg`）
- 交互操作：[docs/设计/企业接入与管理菜单.md](../../docs/设计/企业接入与管理菜单.md) · [docs/设计/交互设计/04-MCP与工具/README.md](../../docs/设计/交互设计/04-MCP与工具/README.md)
- 数据职责（G 独立库 14 项）：[docs/设计/评审稿/企业接入数据库设计.md](../../docs/设计/评审稿/企业接入数据库设计.md)

## 3. 精确代码落点与边界红线

- **独立网关服务**（`services/gateway/src/`）：
  - `main.ts`、`config.ts`、`mcp.ts`、`capabilities.ts`、`dispatch.ts`、`internal.ts`、`provider.ts`、`remote.ts`、`journal.ts`
  - 消除旧 `config.ts` 中门户库存读硬编码特判及旧 `readGroup` 共享开关耦合（**关缓存绝不可导致工具从目录消失**）
- **独立示例业务服务**：`services/stock-mcp/src/main.ts`（分别提供 `stock_lookup`、`stock_availability`、`submit_outbound`、`get_outbound`）
- **Java 内部回验**：`apps/api-java/src/main/java/io/mira/platform/` 暴露供 G 发件前消费单次许可的最终回验接口
- **前端**：
  - `apps/web/src/modules/management/gateway/`：退役旧联测页，拆出「服务与路由」「外部应用与授权策略」「调用审计」正式管理入口
  - `apps/web/src/modules/resources/mcp/`：仅用于空间内引用网关已发布工具子集，不给外部开放权
- **红线**：
  1. **网关独立性**：`services/gateway` 严禁读取 Mira 数据库或通过 Mira 转发外部调用；Mira 进程与库全停时，外部应用（货架屏 D 自身只读、门户 P 代表用户）必须 100% 正常工作；
  2. **禁止入口票透传**：入口 MCP `access_token`、OIDC `id_token`、工作台 Cookie 绝不直接转发给下游仓储或第三方 MCP；
  3. **读写授权严控**：不以 `readOnlyHint`、工具名或 HTTP 方法推断读写，只认经过审核发布的动作类型；默认不开放写动作；
  4. **独立管理与双人复核**：`gateway.manage` 申请开放范围，必须由另一位具备 `gateway.review` 的自然人复核，不可自审；外部授权上限 90 天、单份每日上限 1000 次（按发送意图所属 UTC 日核额，目录列举 `tools/list` 不计次）。

## 4. 数据库与接口契约（G 独立库核心项）

- 表职责：`052` 工具定义与投影、`053–054` 服务与版本、`056` 外部应用授权、`201` 签发与客户端信任、`202` 固定路由与凭据契约、`203` 批准快照、`084` 本次受理调用记录
- 接口：
  - `POST /gateway/v1/admin/*`：服务/工具发布与停用、路由发布、外部授权申请/复核/撤销、审计查询（G 独立核管理者身份与职责）
  - `POST /gateway/v1/invocations`：接收来自 `api-java` 的工作负载身份 + 本次执行证明（不含明文业务票）
  - MCP HTTP 规范路径：`/api/mcp/t/{tenantRef}/svc-{serviceId}/v{version}`（支持受保护资源元数据 `401` 发现、`initialize`/`ping`/`tools/list`/`tools/call`，入口票剩余有效期 ≤ 300 秒）
  - `POST /gateway/v1/authority/events`：独立接收企业 I5 撤权与安全冻结

## 5. 必测用例（正例 + 反例）

1. **工具独立开放与投影**（更新/新增 `tests/authorization/gateway.test.mjs`、`mcp-tools.test.mjs`）：
   - 同一 `stock.read` 下仅开 `stock_availability`：目录仅见可用量、返回仅含编码/可用量/单位（**绝对不含库位**）；直调 `stock_lookup` 返回拒绝且零取票、零仓储请求；
   - 停用 `stock_lookup` 后 `stock_availability` 继续可用；
2. **Mira 全停下的外部独立性**：停止 `apps/api-java` 与 Mira DB 后，外部 D（应用自身只读）与外部 P（代表用户）均正常调通；
3. **反例**：
   - 门户 P 缺用户委托尝试降级为应用自身被拒；D 调写接口被拒；
   - 工具管理员尝试越权自审外部开放策略返回 `403`；
   - 超过当日 UTC 额度返回 `429`，`tools/list` 不消耗额度；
   - 入口票错受众/超时 >300s/重放被拒；内部回验在发件前发现空间撤权立即零发件。

## 6. 验收命令与完成定义（DoD）

```sh
npm run authorization:check
mvn -f apps/api-java/pom.xml test
npm run typecheck -w @mira/web && npm run test:web && npm run test:architecture
```

- 全部通过，并附 Mira 停机下外部独立运行测试通过日志。

## 7. 范围外约束

- Token 复用模式（默认 `C` / `A`）、并发合并与 4 笔账归 `T08`；受控写入意图确认与原单防重归 `T09`。
