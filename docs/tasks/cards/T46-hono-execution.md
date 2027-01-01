# T46 · Hono 执行对话、等待续办与协作

同一前端连接 Hono 能完成提交、补读、审批等待、跨节点恢复与协作。

| 交付范围 | Hono · 节点 · G |
| --- | --- |
| 前置业务依赖 | `T45` |
| 准入条件 | 仅在 Java 签收、Hono 正式业务另行启动后执行。此前只保留 `GET /healthz`。 |

**必读**　[交付规则](../README.md#rules) · [10-对话与任务](../../设计/技术设计/10-对话与任务/README.md) · [12-协作与A2A](../../设计/技术设计/12-协作与A2A/README.md) · [14-审批与回执](../../设计/技术设计/14-审批与回执/README.md) · [沙箱生命周期与会话恢复](../../设计/沙箱生命周期与会话恢复.md) · [双后端一致性与防漂移](../../设计/评审稿/双后端一致性与防漂移.md) · [工程规范](../../../AGENTS.md)

## 代码落点与分工

[Hono 工程规范](../../../apps/api-hono/AGENTS.md) · [外部工程基准](../../../.agents/rules/standards.md)。[运行时](../../../apps/api-hono/src/modules/runtime/runtime.ts)和[任务执行](../../../apps/api-hono/src/modules/jobs/execution.ts)通过[事件传输](../../../apps/api-hono/src/http/events.ts)提供补读。[企业原单](../../../apps/api-hono/src/modules/enterprise/orders.ts)、[子委托](../../../apps/api-hono/src/modules/collaboration/collaboration.ts)、[外部互通](../../../apps/api-hono/src/modules/a2a/a2a.ts)各自复核归属。按[工作台断线重连](../../../tests/platform-ui/db03-workbench.test.mjs)、[两单续办](../../../tests/platform/db03-journey.test.mjs)、[恢复](../../../tests/platform/harness-resume.test.mjs)核对。

## 存储、接口与约束

- 复用 T09、T12、T13、T17、T24、T27、T29 和 T36–T39 的接口、DB03 事务与原号约束。`/api/jobs` 受理与 `/api/v1/runtime/` 节点协议分别核权。独立核 G 最终回验、等待提交及清场。
- 按本安装的 E3/E4 逐格验证。正式开启 T19 时附本端 E1/E2，未开启时必须拒绝云绑定。

## 必测正反例

关联验收　[BA27–51](../01-identity-and-space.md#ba27) · [MC45–46](../02-mcp-gateway-and-reuse.md#mc45) · [SA31–46](../04-sandbox-and-recovery.md#sa31) · [DA08](../../设计/评审稿/数据库验收场景.md#da08)

1. 在同一断点和时钟下验一次扣库、一次结算、原线程接续及纯出站零本地实例。前端流事件与正文分别比对。
2. 伪造旧租约、部分落账、取消未知、交付前撤权和跨版本环均按 Java 同一预期处置。

## 完成定义

```sh
set -e
npm run typecheck -w @mira/api-hono && npm run test:hono && npm run build -w @mira/api-hono
mvn -f apps/api-java/pom.xml test
npm run platform:verify
npm run authorization:verify
npm run test:runner && npm run test:executor
npm run test:integration
npm run test:architecture
```

**范围外与回退**　不把单端实例交另一端继续。停止新领，按原安装清账。
