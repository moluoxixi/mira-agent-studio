# T57 · 不改平台源码接入新的门店库存工具

通用能力部署后，由维护者在界面接入第七个 Agent 候选工具，获准使用方能直接取得可用配置并完成一次隔离查询。

| 本轮状态 | 本地已实现 |
|---|---|
| 牵头 | 网关与工作台 |
| 直接前置 | `T50`、`T08` |
| 关联验收 | [AI08](../05-ai-creation-and-data-access.md#ai08) |

**必读**　[工程规范](../../../AGENTS.md) · [交付规则](../README.md#rules) · [创建即接入](../../设计/AI辅助创建与能力匹配.md#mcp) · [工具使用依据](../../设计/评审稿/能力目录与创作契约.md#binding) · [网关](../../设计/技术设计/07-MCP网关/README.md) · [接口与存储](../../设计/评审稿/能力目录与创作契约.md#commands)

## 代码落点与分工

[手工接入页](../../../apps/web/src/modules/resources/mcp/components/OnboardingPanel/index.vue)通过[客户端](../../../apps/web/src/modules/resources/mcp/client.ts)选择已有连接、核验样例、发布并回读配置。[Java](../../../apps/api-java/src/main/java/io/mira/platform/onboarding/Onboarding.java) 和 [Hono](../../../apps/api-hono/src/modules/onboarding/service.ts) 核对成员资格并登记原操作号。G 按[受信来源](../../../apps/gateway/src/onboarding-source.ts)和[工具定义](../../../apps/gateway/src/onboarding-tools.ts)核验，[发布服务](../../../apps/gateway/src/onboarding.ts)与[独立 MCP 入口](../../../apps/gateway/src/mcp.ts)按服务版本提供查询。保留既有仓储和采购编排。

## 存储、接口与红线

手工接入使用 `onboarding/verifyTools`、`publishService` 和 `readResult`。G 按安装、服务版、工具版和路由修订核准固定端点、具名参数、输出白名单与只读证据。具备资格才给版本地址与接入说明。跨库超时按原号取回执。此卡仅开放已核只读适配，写策略和 Agent 冻结分别归 T58、T59。

## 必测正反例

1. 固定通用构建摘要，再由维护者通过界面登记 `store_inventory_list`，核验、发布、取得无密钥配置。向量不可用仍能由获准外部客户端在隔离环境读取指定门店，并可在内部按权查看候选。用同一构建新增另一只读操作复验，端到端绑定见 [T59](T59-frozen-bindings.md)。
2. 同名不同来源不覆盖。未验证、隐含写入、未知适配、未获准字段不放行。切断发布响应后重开只得一版。外部准入不授予内部绑定权，地址不携带票据。

## 完成定义

**本地核对**　[AI08 双端接入与构建摘要](../../../tests/platform/db03-onboarding.test.mjs)核对了四端摘要不变，发布响应丢失后按原号只取回一个版本。停控制面后，外部客户端查得 `NB02` 的 `MILK-01` 可用量为 64。[外部策略复验](../../../tests/authorization/remote.test.mjs)确认停用机器读取后，旧会话列举和调用均返回 403，内部绑定资格保持独立。

验收保留接入前后四端相同的产物摘要、授权差异、请求与回读证据。对照[工作台选项与回执](../../../tests/platform-ui/db03-workbench.test.mjs)、[同名工具隔离](../../../tests/authorization/capabilities.test.mjs)和[内部按权读取](../../../tests/authorization/internal-read.test.mjs)，控制面退出后复测获准的外部调用。

```sh
set -e
npm run test:architecture
node tools/database/db03-manifest.mjs
mvn -f apps/api-java/pom.xml test
npm run typecheck -w @mira/api-hono && npm run test:hono && npm run build -w @mira/api-hono
npm run test:contracts && npm run test:skills && npm run test:contract
npm run typecheck -w @mira/web && npm run test:web && npm run build -w @mira/web
npm run platform:verify
npm run authorization:verify
```

**范围外与回退**　不上传可执行适配器，不开真实连接。停用新接入时保留已发布版本与原号核对，不能默认迁回同名工具。
