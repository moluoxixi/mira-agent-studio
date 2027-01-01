# T15 · 按行核验答案并将错误转成复测

审核人能从一条有问题的回答追到具体行，补查未完成部分并留下可复测的证据。

| 交付范围 | Java · Web |
| --- | --- |
| 前置业务依赖 | `T27` |
| 准入条件 | 依赖未齐只做隔离样例 |

**必读**　[交付规则](../README.md#rules) · [15-回答质量与数据核验](../../设计/技术设计/15-回答质量与数据核验/README.md) · [09-回答质量与核验](../../设计/交互设计/09-回答质量与核验/README.md) · [17-文件与数据](../../设计/技术设计/17-文件与数据/README.md) · [工程规范](../../../AGENTS.md)

## 代码落点与分工

- [Java 核验](../../../apps/api-java/src/main/java/io/mira/platform/governance/GovernanceQuality.java)与 [Hono 核验](../../../apps/api-hono/src/modules/governance/quality.ts)按授权原件、工作表和行号分批比对。[Java 复测](../../../apps/api-java/src/main/java/io/mira/platform/governance/GovernanceRetest.java)和 [Hono 复测](../../../apps/api-hono/src/modules/governance/retest.ts)按原问题类别生成合成题，再核所选版本和模型权限。
- [核验页](../../../apps/web/src/modules/management/verification/pages/platform/index.vue)负责续查与更正，[质量页](../../../apps/web/src/modules/management/quality/pages/platform/index.vue)记录反馈、评价和复测结果。用[双端核验用例](../../../tests/platform/db03-governance.test.mjs)和[页面交互](../../../apps/web/tests/integration/governance/db03-management.integration.ts)核对 1001 行分轮、原件撤权和切换任务清除旧依据。

## 存储、接口与约束

- `148–152` 区分反馈、质量事项、评价、核验批和事实，引用 `067/135–138` 的受控依据。按回答版本、输入快照、表、行区间与规则版本提交，支持查进度、续查与授权更正。
- 核验只用有权的源字段、单位、版本和交易状态。区分已证实、偏差、不可判定与未处理范围。默认 20 行一批，一轮最多 1000 行，不执行工作簿公式。

## 必测正反例

关联验收　[BA54–55](../01-identity-and-space.md#ba54) · [G09](../03-agent-versions-and-sharing.md#g09) · [MV20](../03-agent-versions-and-sharing.md#mv20) · [DA14](../../设计/评审稿/数据库验收场景.md#da14)

1. 包含重复编号、元与分、空值及相互矛盾回执的表格，逐项对证。1001 行分轮，断点续查不重计，不重跑模型和业务单。
2. 撤权、旧源文件、仅付款或仅统计角色不能读明细或导出原件。未完批不能判整表通过。复测样本重新核用途并去敏。

## 完成定义

```sh
set -e
mvn -f apps/api-java/pom.xml test
npm run platform:verify
npm run typecheck -w @mira/web && npm run test:web && npm run build -w @mira/web
npm run test:architecture
```

**范围外与回退**　不把反馈当批准，不自动改业务记录。旧核验依据失效时保留历史判定并要求重新取证。
