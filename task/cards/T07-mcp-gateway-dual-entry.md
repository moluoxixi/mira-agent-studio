# T07 · 逐工具发布并分别验证两个 MCP 入口

管理员能只开放一个库存工具，内部调用与外部应用分别按自己的主体和字段范围访问。

| 交付范围 | G · Java · Web |
| --- | --- |
| 前置业务依赖 | `T01` |
| 准入条件 | 依赖未齐只做隔离样例 |

**必读**　[交付规则](../README.md#rules) · [MCP统一授权网关](../../docs/设计/MCP统一授权网关.md#tool-access) · [企业接入数据库设计](../../docs/设计/评审稿/企业接入数据库设计.md#mcp) · [06-MCP服务与工具](../../docs/设计/技术设计/06-MCP服务与工具/README.md) · [07-MCP网关](../../docs/设计/技术设计/07-MCP网关/README.md) · [04-MCP与工具](../../docs/设计/交互设计/04-MCP与工具/README.md) · [工程规范](../../AGENTS.md)

## 代码落点与分工

- [网关入口](../../services/gateway/src/main.ts)分流[外部 MCP](../../services/gateway/src/mcp.ts)和[内部调用与管理](../../services/gateway/src/internal.ts)。[工具配置](../../services/gateway/src/config.ts)限定工具版本和字段。[Java 管理入口](../../apps/api-java/src/main/java/io/mira/platform/enterprise/Enterprise.java)按职责裁剪响应，[发件回验](../../apps/api-java/src/main/java/io/mira/platform/enterprise/EnterpriseOrders.java)消费单次许可，Hono 对照[回调处理](../../apps/api-hono/src/modules/enterprise/callbacks.ts)。
- [授权编辑器](../../apps/web/src/modules/management/gateway/components/PolicyEditor/index.vue)分开复核工具与策略，[MCP 服务页](../../apps/web/src/modules/resources/mcp/pages/platform/index.vue)展示可用字段。回归核对[双端管理权限](../../tests/platform/db03-enterprise.test.mjs)、[资源地址与工具授权](../../tests/authorization/gateway.test.mjs)和[逐请求隔离](../../tests/authorization/isolation.test.mjs)。

本卡原验收使用库存样本 `/api/mcp/t/{tenantRef}/svc-stock/v1`。后续新增服务按 [T57](T57-generic-mcp.md) 核验确切版本地址。真实企业服务和路由另验。

## 存储、接口与约束

- G 独立持 `200–203/070/052–054/056`。从工具草稿到不可变版本、服务成员、受信路由和应用授权分别修订、复核与停用。Mira 只留内部 `055` 的受限引用，先以隔离样本验回验契约，选用工具的 T10 再接真实发布版。禁止共享库或复用管理身份。
- 沿用 `/gateway/v1/admin/`、`/gateway/v1/invocations` 和 `/gateway/v1/authority/events`。内部验工作负载、本次执行依据及发件前最终回验。外部只用 `/api/mcp/t/{tenantRef}/svc-{serviceId}/v{version}`，按已登记受众分别校验发现、初始化、列工具和调用。旧 `/mcp` 返回 `404`，禁止携票跳转。
- 外部入口票剩余不超过 300 秒。申请与审核须不同合格自然人，外部授权最长 90 天、每日最多 1000 次，可收紧。工具开放只认审核的标识、版本、字段和入口，不从缓存、动作名或只读提示推导。

## 必测正反例

关联验收　[AC13–18](../02-mcp-gateway-and-reuse.md#ac13) · [MC01–13](../02-mcp-gateway-and-reuse.md#mc01) · [DA05](../../docs/设计/评审稿/数据库验收场景.md#da05)

1. 只开 `stock_lookup`，检查 `tools/list` 与 `tools/call` 一致，再单独开 `stock_availability`。关掉缓存或换授权策略，目录和投影保持不变。
2. 以无外发的受控替身和企业样本验证关停 Mira 进程与库后外部只读仍可用，内部最终回验不可用即停止。自审、错受众、越字段、过期、应用自身写以及入口票透传全部拒绝。

## 完成定义

```sh
set -e
mvn -f apps/api-java/pom.xml test
npm run platform:verify
npm run authorization:verify
npm run typecheck -w @mira/web && npm run test:web && npm run build -w @mira/web
npm run test:architecture
```

**范围外与回退**　真实取票、产生费用的发件及写入分别在 T31 就绪后交 T08、T09 联验。停用具体工具及路由时保留历史版本和查单证据。
