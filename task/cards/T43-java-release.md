# T43 · 用一个 Java 安装完成端到端签收

按本轮 Java 与 Fast 的申报范围，关闭 Hono 和阿里云后，在一个新安装上完成从登录到出库、换节点恢复和审计追查。

| 交付范围 | Java · Web · G · 节点 |
| --- | --- |
| 前置业务依赖 | `T03`、`T05`、`T15`、`T17`、`T20`、`T22`、`T23`、`T29`、`T30`、`T33` |
| 准入条件 | 依赖未齐只做隔离样例 |

**必读**　[交付规则](../README.md#rules) · [双后端一致性与防漂移](../../docs/设计/评审稿/双后端一致性与防漂移.md#record) · [数据库验收场景](../../docs/设计/评审稿/数据库验收场景.md) · [平台演进方案](../../docs/设计/平台演进方案.md#delivery) · [21-跨模块调用链](../../docs/设计/技术设计/21-跨模块调用链/README.md) · [13-业务全流程](../../docs/设计/交互设计/13-业务全流程/README.md) · [工程规范](../../AGENTS.md)

## 代码落点与分工

[DB03 安装](../../platform/v1/migrations/db03/manifest.json)和[身份网关夹具](../../tests/authorization/stack.mjs)建立独立环境。[同安装主线](../../tests/platform/db03-acceptance.test.mjs)按[连续出库步骤](../../tests/platform/db03-acceptance.mjs)对照三个租户的两笔业务，另查[工作台断线补读](../../tests/platform-ui/db03-workbench.test.mjs)、[整条旅程](../../tests/platform/db03-journey.test.mjs)与[构建和进程记录](../../scripts/check-platform.mjs)。按[分域验收](../README.md#acceptance)区分本机回环、隔离环境和经授权的实机。

## 存储、接口与约束

- 先核唯一写入方、DB03 依赖和开关，按安装保留契约、环境、测试数据和脱敏证据摘要。Java 自己承担工作台业务。另停掉 Mira，按 [T09](T09-controlled-writes-and-receipts.md) 验门户查回自己提交的原单，不能借门户读工作台单据。
- 在分开的租户分别覆盖手动与推送。每个租户以同一库存助手版本走完 [BA62 连续两单](../01-identity-and-space.md#journey)，逐单关联提交、任务、双租约、实例、工作区头、G 原单、W 受理、结算与交付。按申报现场分别验三种知识产品，单租户不换源。
- 若启用材料、网页、AI 编辑、独立 IAM 或阿里云，追加 T28、T16、T34、T49、T19 对应证据。没有开启的入口测拒绝，不把“不适用”计为正例。

## 必测正反例

关联验收　[BA62–64](../01-identity-and-space.md#ba62) · [SA54–56](../04-sandbox-and-recovery.md#sa54) · [G16](../03-agent-versions-and-sharing.md#g16) · [DA16](../../docs/设计/评审稿/数据库验收场景.md#da16)

1. 空库登录、试跑发布、跨空间选版、正式查询及断线补读后连续出库。首单等待释放后换节点，按两种编号查单。第二单持久保存回执后中断回答，重启并重复办结。库存从 Q 到 Q−1 再到 Q−2，办结不增加调用、扣库或费用。
2. 撤权、重复提交、供应商失联、备份落后、错误构建证明和第二写入者逐项注入。补验协作、岗位、质量与恢复分支，任何未决外发保持冻结。

## 完成定义

```sh
set -e
npm run build && npm test
mvn -f apps/api-java/pom.xml test
npm run platform:verify
npm run authorization:verify
npm run test:runner && npm run test:executor
npm run test:integration
npm run test:architecture
```

在备有隔离环境时另跑 `npm run test:isolated`。对已申报 Fast 现场另核 T17 的清场和跨节点证据。前端、网关与后端分别附版本，不能以构建成功替代办理结果。

**范围外与回退**　只签本安装和已验功能，不替 Hono 或云侧签收。阻断项明确责任卡与复验条件，退回同版受信恢复点。
