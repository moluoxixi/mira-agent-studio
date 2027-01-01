# T59 · 把工具和 Skill 版本冻结到发布候选

每个助手按同一契约冻结工具和技能版本，运行、续办和接管不动态发现。

| 本轮状态 | 本地已实现 |
|---|---|
| 牵头 | 版本与执行 |
| 直接前置 | `T58`、`T10`、`T11`、`T46` |
| 关联验收 | [AI10](../05-ai-creation-and-data-access.md#ai10) |

**必读**　[工程规范](../../../AGENTS.md) · [交付规则](../README.md#rules) · [版本上限](../../设计/AI辅助创建与能力匹配.md#frozen) · [唯一绑定契约](../../设计/评审稿/能力目录与创作契约.md#binding) · [发布与试跑](../../设计/技术设计/04-Agent与Soul/README.md#并行修订试跑和发布) · [接口与存储](../../设计/评审稿/能力目录与创作契约.md#commands)

## 代码落点与分工

[工作台选择](../../../apps/web/src/modules/workbench/agent/components/DraftResources/index.vue)和[稿件契约](../../../packages/contracts/src/agent-studio.ts)使用[确切工具绑定](../../../packages/contracts/src/tool-binding.ts)。[Java 绑定校验](../../../apps/api-java/src/main/java/io/mira/platform/agents/ToolBinding.java)与 [Hono 草稿](../../../apps/api-hono/src/modules/release/agents.ts)核对配置。[Java](../../../apps/api-java/src/main/java/io/mira/platform/release/Releases.java) 和 [Hono](../../../apps/api-hono/src/modules/release/releases.ts) 在发布时冻结版本。[Java 任务](../../../apps/api-java/src/main/java/io/mira/platform/jobs/Jobs.java)和 [Hono 任务](../../../apps/api-hono/src/modules/jobs/jobs.ts)沿原绑定向[网关](../../../apps/gateway/src/binding.ts)核验现权。

## 存储、接口与红线

将 Agent 配置 `tools` 原地改为确切绑定对象数组，空数组表示不用工具。冻结来源、服务、工具、Skill 版本、定义与策略修订、完整授权路径及行列上限。将确认过的业务范围、必需依据和禁止后果连同绑定一起校验。同步去掉字符串数组、别名解析、名称推权与过时样例，保留独立采购业务规则。运行只核原绑定和当前资格，禁止调用发现与推荐。

## 必测正反例

1. 按同一契约发布 A、B 两版并同时投放。仅 B 能调用 T57 新工具。停掉目录、引入另一同名服务并中断运行后恢复，A、B 仍按原版工作，目录调用次数均为零。
2. 撤回再同名重授、策略变化、工具引用错版、传入名称字符串、混合数组、33 项工具或通过协作者间接下单均须阻断相应操作。处置回执可按独立权限核对，禁止转交已失权人员。

## 完成定义

**本地核对**　[AI10 双版执行](../../../tests/platform/db03-jobs.test.mjs)中，仅 B 可用新增工具，重开后仍按原服务和定义摘要发件，发现调用为零。[退役恢复](../../../tests/platform/db03-runtime.test.mjs)和 [AI27 独立复验](../../../tests/platform/db03-independent.test.mjs)覆盖撤权后的同号重放、旧会话无工具追问、任务列表与详情、原路由选择。失效绑定不会借新版恢复。[协作重启](../../../tests/platform/db03-collab.test.mjs)验证协作者也不能借已登记写工具间接下单，重启后仍未查询目录。

对照[发布拒绝样本](../../../tests/platform/db03-release.test.mjs)、[协作收窄与恢复](../../../tests/platform/db03-collab.test.mjs)及[授权隔离](../../../tests/authorization/isolation.test.mjs)，列明所有消费者、唯一表示的往返结果和删项、运行请求中的绑定摘要及各阶段发现调用计数。

```sh
set -e
npm run test:architecture
node tools/database/db03-manifest.mjs
mvn -f apps/api-java/pom.xml test
npm run typecheck -w @mira/api-hono && npm run test:hono && npm run build -w @mira/api-hono
npm run test:contracts && npm run test:skills && npm run test:contract
npm run typecheck -w @mira/web && npm run test:web && npm run build -w @mira/web
npm run test:runner && npm run test:executor && npm run test:integration
npm run platform:verify
npm run authorization:verify
```

**范围外与回退**　不原地改正式版，不能按名字自动补齐。上限不可核实时只读待核，停发新版，保留原版、在途与授权水位。
