# T31 · 首笔付费调用前预留并唯一结算

在真实模型试连、网关发件或沙箱分配前核清费用归属，丢失响应仍只结算一次。

| 交付范围 | Java · 计量 |
| --- | --- |
| 前置业务依赖 | `T32` |
| 准入条件 | 依赖未齐只做隔离样例 |

**必读**　[交付规则](../README.md#rules) · [18-用量与预算](../../docs/设计/技术设计/18-用量与预算/README.md) · [企业接入数据库设计](../../docs/设计/评审稿/企业接入数据库设计.md#model-data) · [分阶段实施清单](../../docs/设计/评审稿/分阶段实施清单.md#early) · [12-用量日志与恢复](../../docs/设计/交互设计/12-用量日志与恢复/README.md) · [工程规范](../../AGENTS.md)

## 代码落点与分工

[Java 账本](../../apps/api-java/src/main/java/io/mira/platform/budget/Budget.java)、[费率与限额](../../apps/api-java/src/main/java/io/mira/platform/budget/Rates.java)、[费用归属](../../apps/api-java/src/main/java/io/mira/platform/release/Funding.java)和 [Hono 预算模块](../../apps/api-hono/src/modules/budget/public.ts)共用[预算迁移与语句](../../spec/control/domains/budget/)。[工作台用量与调额](../../apps/web/src/modules/management/usage/pages/)按权限分开。先跑[并发限额](../../tests/platform/db03-budget.test.mjs)与[代付](../../tests/platform/db03-sponsor.test.mjs)，再从[模型](../../tests/platform/db03-model.test.mjs)和[检索](../../tests/platform/db03-knowledge.test.mjs)复验未知预留和迟到账单。云端保管时长与实际账期须另验。

<a id="before-charge"></a>

## 存储、接口与约束

- `167–173` 固定价格、规则、账本、例外、基线及告警，`188–194` 分开物理调用、用量、唯一结算、账单与预留。`168` 是预算规则，`169` 是账本。价格和计量单位按有效版本核算，金额用[原币亿分之一单位 E8](../../docs/设计/评审稿/结构化内容约定.md)。
- 合成预留通过只允许继续隔离开发。每条路径首次计费前，按[跨批前置](../../docs/设计/评审稿/分阶段实施清单.md#early)核定原号、定价、预留、用量、唯一结算、未决恢复和独立见证。逐项交付已审结构或等价证据，注明不适用项。缺一项即阻断该路径外发。
- `188` 按实际来源关联运行 `097`、试验 `146` 或其他获准依据，`189` 核适用的来源记录 `120`。首用卡递归补齐所建外键的目标结构，未使用的业务不造占位行。
- 按原调用号和费用承担关系一次预留。未发才释放，可能已发保留待核，真实回执按唯一来源更正追加。容量 `134` 与费用分别核。G 纯外部调用不造 Mira 任务与费用。
- 预留、确认发件、提交用量和重读结算均校验原号、摘要、租户及预期修订。余额不足在网络调用前阻断。保管时间按物理资源与账期计算。

## 必测正反例

关联验收　[BA56–57](../01-identity-and-space.md#ba56) · [MV20](../03-agent-versions-and-sharing.md#mv20) · [G11](../03-agent-versions-and-sharing.md#g11) · [G16](../03-agent-versions-and-sharing.md#g16) · [DA12](../../docs/设计/评审稿/数据库验收场景.md#da12)

1. 两次并发争最后一份额度，只有一方获准。跨日重放用量、相同调用多次投递和重连补读后只存在一笔有效结算。
2. 更换默认版、离职和跨空间共享不改变历史归属。缺费率、身份歧义、未知结果不能记免费。验证未发退额、已发待核和差额更正。
3. 逐项撤去适用父项或见证，核外发为零。补齐后模拟已发丢回执，重开仍保留原预留，按原号查回并重复提交用量只结算一次。

## 完成定义

```sh
set -e
mvn -f apps/api-java/pom.xml test
npm run platform:verify
npm run test:domain && npm run test:contracts && npm run test:contract
npm run test:architecture
```

**范围外与回退**　不依赖真实模型或业务订单才编写保护逻辑。报表与异常告警联验交 T48。计量失联时关闭新的付费发件。
