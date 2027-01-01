# T21 · 真实试连、发布模型并设置企业默认

用一次受限试连证明指定连接和模型可用，通过后才能发布并选作企业默认。

| 交付范围 | Java · Web |
| --- | --- |
| 前置业务依赖 | `T04`、`T36` |
| 准入条件 | 依赖未齐只做隔离样例 |

**必读**　[交付规则](../README.md#rules) · [09-模型与连接](../../设计/技术设计/09-模型与连接/README.md) · [平台演进方案](../../设计/平台演进方案.md#stack-choice) · [企业接入数据库设计](../../设计/评审稿/企业接入数据库设计.md#model-data) · [18-用量与预算](../../设计/技术设计/18-用量与预算/README.md) · [工程规范](../../../AGENTS.md)

## 代码落点与分工

- Java 的 [ModelService](../../../apps/api-java/src/main/java/io/mira/platform/model/ModelService.java) 将试连、发布和默认值绑定到确切修订，经[预算服务](../../../apps/api-java/src/main/java/io/mira/platform/budget/Budget.java)预留后调用 [Spring AI 适配器](../../../apps/api-java/src/main/java/io/mira/platform/model/OpenAiChat.java)。Hono 对照[模型服务](../../../apps/api-hono/src/modules/model/models.ts)和 [AI SDK 适配器](../../../apps/api-hono/src/modules/model/provider.ts)。
- [模型页](../../../apps/web/src/modules/settings/models/pages/platform/index.vue)按[试连状态](../../../apps/web/src/modules/settings/models/readiness.ts)控制发布入口。[模型回归](../../../tests/platform/db03-model.test.mjs)核实际请求、结算及在途撤权，[企业接入回归](../../../tests/platform/db03-enterprise-model.test.mjs)核超时、改密与同号重开。

协议用例使用固定回答。另以本机 Qwen3.5-2B 实际推理，经回环 Chat Completions 接口回传模型的输入、输出词元数。两端分别复核原号重放、实际结算与重启后的默认版。外部供应商须另行取证。

## 存储、接口与约束

- `/api/v1/models/` 的 `probe/publish/enable/setDefault/disable` 绑定 `046`、连接修订和策略。`146/147` 记录独立试验及适用分配，模型探测不伪造助手或正式运行，先预留再发固定无业务内容的探测词，限制时长、输出与成本。`068` 默认可空。
- `ModelService.ROUTES` 显式登记 `setDefault`，保留操作名大小写。试连先过 [T31 首次计费检查](T31-budget-settlement.md#before-charge)，按 `146` 的试连类型核目标，候选专属的 `057/058/072` 不作为模型试连输入。
- 分清配置有效、连接可达、真实生成和能力验证。禁用 SDK 自动工具执行、隐式重试及模型替换。响应只交付安全诊断、用量和修订范围，远程调用在事务外。

## 必测正反例

关联验收　[BA15–16](../01-identity-and-space.md#ba15) · [模型判据](../../设计/评审稿/数据库验收场景.md#model-checks) · [G08](../03-agent-versions-and-sharing.md#g08) · [DA05](../../设计/评审稿/数据库验收场景.md#da05)

1. 本地和外部模型分开取证，试连成功后才能发布。修改地址、凭据、模型或能力后旧证明不能覆盖新版本。停用展示受影响绑定。
2. 供应商超时、伪成功空答案、越权试连、预算不足、重放同一探测，均无第二次计费请求。未确认用量保留待核。
3. 缺计量依据时供应商请求为零。补齐后在无助手、无正式任务的安装上完成试连、发布和设默认，核一次结算及同租户确切版本，跨租户设默认失败。

## 完成定义

```sh
set -e
mvn -f apps/api-java/pom.xml test
npm run platform:verify
npm run typecheck -w @mira/web && npm run test:web && npm run build -w @mira/web
npm run test:architecture
```

已有项目固定权重的机器另运行下列命令。先检查文件再校验，缺少权重时停止。每次用例的 `QWEN-LOCAL` 记录来源摘要、请求次数、模型版本、用量与结算。仅限当前本地模型和文字能力。

```sh
set -e
test -f .data/models/qwen-local.gguf
node tools/dev/model.ts
for side in java hono; do
  MIRA_TEST_DB03_BACKEND="$side" MIRA_TEST_DB03_QWEN=1 node --test --test-reporter=tap --test-name-pattern='Qwen3.5' tests/platform/db03-model.test.mjs
done
```

**范围外与回退**　不借用正式会话、知识材料或工具调用。禁用时阻断新增绑定，原任务保留原版和单号。
