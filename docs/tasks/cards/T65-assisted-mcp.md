# T65 · 从文档或已有 MCP 批量接入接口

已有接口按来源逐项生成可核实的候选，无实际接口时只产生接入需求。

| 本轮状态 | 本地已实现 |
|---|---|
| 牵头 | 接入与导入 |
| 直接前置 | `T58`、`T60`、`T64` |
| 关联验收 | [AI16](../05-ai-creation-and-data-access.md#ai16) |

**必读**　[工程规范](../../../AGENTS.md) · [交付规则](../README.md#rules) · [创建即接入](../../设计/AI辅助创建与能力匹配.md#mcp) · [工具使用依据](../../设计/评审稿/能力目录与创作契约.md#binding) · [网关](../../设计/技术设计/07-MCP网关/README.md) · [接口与存储](../../设计/评审稿/能力目录与创作契约.md#commands)

## 代码落点与分工

[批量接入页](../../../apps/web/src/modules/resources/mcp/components/ImportPanel/index.vue)在本地[提取文档](../../../apps/web/src/utils/files/extract.ts)，由[导入客户端](../../../apps/web/src/modules/resources/mcp/importer.ts)按[共享契约](../../../packages/contracts/src/mcp.ts)提交选项。[Java](../../../apps/api-java/src/main/java/io/mira/platform/onboarding/Onboarding.java) 和 [Hono](../../../apps/api-hono/src/modules/onboarding/service.ts) 核对接入权限和原操作号。G 负责[来源定位与去重](../../../apps/gateway/src/onboarding-import.ts)和[受控核验](../../../apps/gateway/src/onboarding-tools.ts)。真实连接及[凭据保管](../../../apps/gateway/src/credentials.ts)由独立网关负责，禁止复用模型密钥。

## 存储、接口与红线

`onboarding/importTools` 仅在维护期读取注册的 MCP 或受控文档，产出来源、操作、输入与输出、限制和证据位置。按操作与摘要查重，再走 T57 的核验、发布、回读。明确选中集合有一项待核就不能发布该集合。无可调用来源仅落接入需求。

## 必测正反例

1. 给出已有 MCP、OpenAPI、Swagger、Word、Markdown、脱敏 cURL 与响应样例。重复来源合并出可比较差异，只确认成功项，发布后取带确切版本的无密钥配置。失败项修正再验。
2. 文档要求执行命令、跟随未登记链接、含有效凭据或没有实际接口时禁止执行、传给模型或生成可接入回执。选择集核验后定义改变须重新审查，重复导入不重复建服务。

## 完成定义

**本地核对**　[七种来源与去重](../../../tests/authorization/provision.test.mjs)把同一操作归为一项，保留七处证据，重复导入未另建服务。[工作台断线恢复](../../../tests/platform-ui/db03-workbench.test.mjs)验证 Word 在本地提取，凭据在提交前拦截，待核项不能混入发布集，按原号只取回一个获准工具。导入未调用模型。

对照[不可信材料与纯需求](../../../tests/authorization/portal.test.mjs)，记录逐格式证据位置、出站目标、入模字段、有效工具数和未知结果按原号恢复的过程。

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

**范围外与回退**　不生成上游业务后端、任意脚本或新协议适配器。关闭批量导入后保留已确认稿件、手工入口和 G 的真实回执。
