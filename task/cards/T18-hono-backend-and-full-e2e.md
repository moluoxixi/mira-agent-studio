# T18 · apps/api-hono 正式业务交付、双端防漂移与全栈发布验收

> **用法**：直接交给 AI 编码代理执行。严禁本地 `git push`。

| 字段 | 内容 |
| --- | --- |
| 编号 / 阶段 | `T18` · 第七批（在 `T01–T17` Java 主线稳定后执行，补齐 Hono 第二后端并完成整平台全栈验收） |
| 目标端 | `apps/api-hono/` · `apps/web/` · `packages/{contracts,domain}/` · `tests/{platform,authorization,architecture}/` |
| 前置业务依赖 | `T01`–`T17`（Java 控制面契约与 DB03 物理表均已定型验收通过） |
| 共用文件写锁 | `apps/api-hono/src/`、`apps/web/src/utils/request/`、`scripts/test-suites.ts` |

## 1. 一句话成品目标

在 **`apps/api-hono`** 上按与 `apps/api-java` 完全一致的 **DB03 物理结构、平台 v1 / 工作台 HTTP 契约与独立网关契约**，使用 **Hono + Vercel AI SDK Core** 独立交付完整业务后端（与 `apps/web` 的 `@ai-sdk/vue` + Mira 自定义传输对齐），通过**同组样本双端（Java / Hono）一致性防漂移回归**，并完成全系统端到端发布验收（阿里云沙箱 `T19` 延后项外全覆盖）。

## 2. 必读权威文档与工程规范

- Hono 目录与规范：[apps/api-hono/AGENTS.md](../../apps/api-hono/AGENTS.md) · [.agents/rules/common/hono.md](../../.agents/rules/common/hono.md)
- 双端防漂移契约：[docs/设计/评审稿/双后端一致性与防漂移.md](../../docs/设计/评审稿/双后端一致性与防漂移.md)
- 前端传输与技术选型：[docs/设计/技术设计/01-工程与模块/README.md](../../docs/设计/技术设计/01-工程与模块/README.md) · [docs/设计/技术设计/03-前端架构/README.md](../../docs/设计/技术设计/03-前端架构/README.md)
- 完整调用链：[docs/设计/技术设计/21-跨模块调用链/README.md](../../docs/设计/技术设计/21-跨模块调用链/README.md)

## 3. 精确代码落点与边界红线

- **Hono 后端**（`apps/api-hono/src/`）：
  - `bootstrap/main.ts`、`http/app.ts`（保留 `/healthz`，按 `src/modules/<领域>/` 组织业务模块，跨模块只从 `public.ts` 具名导入）
  - 复用 `@mira/contracts`、`@mira/domain`、`@mira/runner`；使用 Vercel AI SDK Core 对接受控模型连接，禁止在路由层或 SDK 回调里绕过授权/预留/审计边界
  - **独立建库与空库首装**：支持从空库建立 DB03，绝不代理转发请求给 `apps/api-java`，也不在 `apps/api` 恢复旧 NestJS HTTP 入口
- **双端契约测试夹具**：扩展 `tests/platform/fixture.mjs` 与 `tests/authorization/` 支持切换 `java` / `hono` 两种独立后端跑同一套断言矩阵
- **红线**：
  1. **绝不互转与混写**：每个申报安装只运行唯一一种写入后端（Java 或 Hono），严禁把未实现的接口悄悄代理给另一后端，严禁双后端共写同一库；
  2. **同源防漂移**：同一组正反输入（OIDC 登录、SP-1 空间、单源知识库、默认 `C` 复用与 4 笔账、写独占防重、Agent 多版本与 `requireTests`、跨空间选版、SSE 补读、13 份原件、A→B 协作、数字员工、质量/预算/审计、个人网页看板、OpenSandbox Fast 跨节点恢复）在 Java 与 Hono 上必须产出等价状态码、错误码、授权决定、原单与结算计数；
  3. **依赖与架构检查**：所有新测试必须登记进 `scripts/test-suites.ts`，通过 `npm run test:architecture`；不修改历史数据中的 `nest` 标识。

## 4. 全栈端到端发布验收矩阵（Java + Hono 逐端独立签收）

1. **身份与空间**：空库首装 → OIDC 登录（B/C 档）→ 手动/SP-1 空间切换 → 6 组管理菜单权限隔离；
2. **网关与默认 `C` 复用**：单次 Agent 高频调用同系统读工具（验证 4 笔账：默认 `C` 换票最小化，决策/回验/W 逐笔不省）→ 写操作意图确认、企业审批、丢响应查单防重 → Mira 停机外部应用照常；
3. **多版本、协作与数字员工**：同助手 v1/v2/v3/v4 试点并行 → `requireTests` 门禁 → A→B 协作与环检测 → 数字员工试岗上岗与独立岗位派工；
4. **OpenSandbox Fast 与治理**：审批等待释放微虚拟机 → 清节点跨节点恢复文件与 Codex/DSH 原生会话 → 13 份原件准备单 → 个人网页按访客鉴权与 AI 云端改版 → 逐行核验、预算唯一结算、脱敏审计与密封备份恢复演练。

## 5. 验收命令与完成定义（DoD）

```sh
npm run build
npm run test:hono && npm run typecheck -w @mira/api-hono && npm run build -w @mira/api-hono
mvn -f apps/api-java/pom.xml test
npm run platform:verify
npm run authorization:verify
npm test
npm run test:architecture
python3 -B docs/设计/编制/绘图.py --check && python3 -B docs/设计/编制/索引.py --check && python3 -B docs/设计/编制/成册.py --check
```

- 全部命令退出码 0；产出 Java 与 Hono 两份独立完整验收记录（标注 `T19 阿里云沙箱` 为本轮明确延后项，其余全项通过）。

## 6. 范围外约束

- 阿里云 Agent Sandbox 实联仍保留在 `T19`（延后），不在本卡伪造云端实联通过结论。
