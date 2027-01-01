# T73 · 用十万项资源评测完整任务匹配

按冻结题集比较检索、组合、正确追问和真实试跑结果，输出可重复的容量与质量报告。

| 本轮状态 | 本地程序评测通过，盲评待签收 |
|---|---|
| 牵头 | 质量与容量 |
| 直接前置 | `T70`、`T72` |
| 关联验收 | [AI24](../05-ai-creation-and-data-access.md#ai24) |

**必读**　[工程规范](../../../AGENTS.md) · [交付规则](../README.md#rules) · [评测口径](../05-ai-creation-and-data-access.md#quality) · [审核结论](../../设计/方案多维度审核报告.md#creation-review) · [双端对照](../../设计/评审稿/双后端一致性与防漂移.md#object-rollout) · [接口与存储](../../设计/评审稿/能力目录与创作契约.md#commands)

## 代码落点与分工

将小样本双端断言登记进[测试发现](../../../tools/verify/test-suites.ts)、[独立安装核验](../../../tools/verify/check-platform.mjs)与[证据规则](../../../tools/verify/platform-evidence.mjs)。大样本在[平台测试](../../../tests/platform/)按相同判分单列完整跑次，保存固定种子、脱敏数据和原始分项计数。

## 存储、接口与红线

按[冻结题集](../05-ai-creation-and-data-access.md#quality)记录样本、角色、资源分布、主数据、模型与索引修订。分别衡量可见范围、召回、首选、组合、追问、无解、实际试跑和拒绝。大样本不得以内存排名或小样本成功替代独立安装。

## 必测正反例

1. 在一万和十万项上依次跑关键词、语义、混合、加入约束的组合方案，固定同一候选范围与计费规则。对照并列、同义、过期和罕见能力，保留人工可复算的业务结果。
2. 向样本加入无权同名高分项、禁写冲突、缺失授权和错误计量。即使总体准确率高，越权、错误自动采纳、运行时发现或漏计费用均单列阻断。跳题、换分母和模型自评不得签收。

## 完成定义

**本地核对**　[完整评测](../../../tests/platform/matching/run.mjs)分开校准题与冻结题。四个独立安装完成四策略对照及共 108,000 次正式压力请求。[本轮摘要](../evidence/matching/summary-8a1abc5105e6.json)与原件经[复算程序](../../../tests/platform/matching-verify.mjs)验算。[本轮核对](../本轮本地验收.md#matching)分开统计公开检索、创建方案、覆盖不全与各轮时延。[修订版](../本轮本地验收.md#matching-pr11)与[首次合并版](../本轮本地验收.md#first-matching)仅供对照。两位业务评审的独立答卷、分歧裁决和签收待办。

复查本批原件用 `npm run verify:matching -- "$HOME/workspace/Mira-验收/本地能力匹配-20261227-7"`。重新评测后，改用命令输出的新目录。

交判分明细、误配分类、盲审争议、两端独立报告、费用与时延分布。未跑全或漏交原始计数均为待验。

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
npm run test:matching
```

**范围外与回退**　不把目标值当测量，不发送真实企业资料。策略未达标时回到上一已核策略或人工选择，保留失败样本和可追溯报告。
