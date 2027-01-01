# T70 · 用独立题集和隔离试跑验证推荐

生成题目经确认后独立验证候选，错配、越权和漏查不能通过发布审核。

| 本轮状态 | 本地已实现 |
|---|---|
| 牵头 | 质量与发布 |
| 直接前置 | `T69`、`T38`、`T12` |
| 关联验收 | [AI21](../05-ai-creation-and-data-access.md#ai21) |

**必读**　[工程规范](../../../AGENTS.md) · [交付规则](../README.md#rules) · [候选与试跑](../../设计/技术设计/04-Agent与Soul/README.md#并行修订试跑和发布) · [原稿交互](../../设计/交互设计/02-Agent与Soul/README.md#04-用一句话创建助手) · [权限截止](../../设计/统一权限系统与接入契约.md#stop) · [接口与存储](../../设计/评审稿/能力目录与创作契约.md#commands)

## 代码落点与分工

[原稿试跑](../../../apps/web/src/modules/workbench/agent/components/DraftEditor/index.vue)、[独立核题](../../../apps/web/src/modules/workbench/agent/components/Checks/index.vue)和[试跑报告](../../../apps/web/src/modules/workbench/agent/components/TrialEvidence/index.vue)共用[题目与证据契约](../../../packages/contracts/src/trial-check.ts)。[Java](../../../apps/api-java/src/main/java/io/mira/platform/release/TrialCheck.java) 与 [Hono](../../../apps/api-hono/src/modules/release/trial-check.ts)只读合成数据并独立核算。[Java 发布](../../../apps/api-java/src/main/java/io/mira/platform/release/Releases.java)和 [Hono 发布](../../../apps/api-hono/src/modules/release/releases.ts)复核题集、原稿与试跑凭证。

## 存储、接口与红线

题目建议、人工确认、独立保留题和执行回执分开。`agents/setSamples` 按原修订核对整套题，只更新明确选中的题。普通编辑者原样保留独立题。增改保留题须由原作者以外的核题人办理，同一次保存不得改写普通题。`trial`、`readiness` 与提交审核均核对同一配置、题集、资格、环境和策略修订。标注预期数据、允许动作、禁止动作与实际出站，不能仅由生成模型自判。

## 必测正反例

1. 用两店同商品、跨日退货、分页末项及临界零值验证全链。预期 11 件、另一店独立算、异常缺项追问，合成投递只到受控接收端。改依赖后旧试跑证据失效。
2. 模拟推荐漏末页、必下单、把箱当件或向真实接收者投递，即使文本答案像正确也应失败。题目被换、试用到期、凭据撤回、证据缺失时不能提交可发布结论。

## 完成定义

**本地核对**　[核题人](../../../apps/web/tests/integration/agents/checks.integration.ts)按助手编号维护独立保留题，无须读取作者原稿。[双端试跑](../../../tests/platform/db03-trial-check.test.mjs)拒绝漏页、错单位、越权投递及过期证据。浏览器首次漏行未通过，重跑三页得到 11、0、7 件，每次成功只模拟投递一次，真实业务写入为零。见 `work/验收-T70/验收记录.md`。已提交的题集按原号查回执，断线期间的新编辑不会随原回执标为已保存。试跑首次未送达时，按原号核对不会启动模型或补投。查已有结果须重新校验草稿、题集修订与当前权限。见[草稿试跑](../../../apps/web/tests/integration/agents/db03-trial.integration.ts)。

在[隔离试跑](../../../tests/platform/db03-trial-check.test.mjs)、[候选](../../../tests/platform/db03-release.test.mjs)、[运行](../../../tests/platform/db03-runtime.test.mjs)与[工作台](../../../tests/platform-ui/db03-workbench.test.mjs)提交题目来源、人工判据、运行与证据引用、拒绝样例和实测副作用计数。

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

**范围外与回退**　不开放真实写入、实际硬件或生产定时任务。失败保留原稿和允许的证据，重验后再走原审批。
