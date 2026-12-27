# T33 · 保全、到期清理与同安装恢复演练

将一份旧备份还原到隔离区，证明新近撤权、删除、保全和未决责任不会随之丢失。

| 交付范围 | Java · 运维 · Web |
| --- | --- |
| 前置业务依赖 | `T48` |
| 准入条件 | 依赖未齐只做隔离样例 |

**必读**　[交付规则](../README.md#rules) · [20-部署与恢复](../../docs/设计/技术设计/20-部署与恢复/README.md) · [全平台数据库设计](../../docs/设计/评审稿/全平台数据库设计.md#recovery-cut) · [数据库验收场景](../../docs/设计/评审稿/数据库验收场景.md#da16) · [12-用量日志与恢复](../../docs/设计/交互设计/12-用量日志与恢复/README.md) · [工程规范](../../AGENTS.md)

## 代码落点与分工

[Java 留存与恢复](../../apps/api-java/src/main/java/io/mira/platform/Db03GovernanceRecovery.java)、[Hono 留存与恢复](../../apps/api-hono/src/modules/governance/recovery.ts)及[工作台](../../apps/web/src/modules/management/recovery/pages/platform/index.vue)管理保全、预览和清理。[DB03 备份工具](../../platform/tools/db03-backup.mjs)按[恢复手册](../../platform/v1/operations.md#db03-同安装隔离恢复)操作，复验[同安装隔离恢复](../../tests/platform/db03-governance-recovery.test.mjs)与[跨端拒绝](../../tests/platform/storage.test.mjs)。原有 `scripts/data.ts` 和 `scripts/central.ts` 不接管 DB03。

## 存储、接口与约束

- `182–187` 管留存策略、清理、备份、恢复和对象回收。自动清理默认关，按七类数据及 1–3650 天限制核策略。保全、审批、未决回执、唯一副本或费用争议优先阻断清理。
- 离线检查、密封备份、隔离预览、申请恢复和解除冻结分步留证。核安装、栈、方言、DB03 版本及独立密钥，先封旧写者、升代次、清缓存，再以 `080/082/083` 合并撤销、删除、在途与余额。G 和节点分别核原号。
- 恢复前只读预览，禁止外发和挂载。记录恢复点、实际停机、未决差异与责任人。未批准接管时不接触现用数据。

## 必测正反例

关联验收　[BA59](../01-identity-and-space.md#ba59) · [BA60–61](../01-identity-and-space.md#ba60) · [G13–15](../03-agent-versions-and-sharing.md#g13) · [DA15](../../docs/设计/评审稿/数据库验收场景.md#da15)

1. 在一次备份后撤权、删除材料并生成未决发件。恢复到隔离区验证未复权、未恢复已删内容、未重发，保全项有据可查。重复清理不误删共享对象。
2. 篡改内容、缺见证、错栈、外来卷、同时两写者和迟到清理均拒。恢复失败后旧现场与证据仍可核对。

3. 按[演练归档的保全和退役](../../platform/v1/operations.md#演练归档的保全和退役)核同一份副本多重保全、分次解除、末份拦截、替代副本变更、独立复核和已退役副本拒绝恢复。仅对合成演练执行退役，外部备份另验。

## 完成定义

```sh
set -e
mvn -f apps/api-java/pom.xml test
npm run platform:verify
npm run typecheck -w @mira/web && npm run test:web && npm run build -w @mira/web
npm run test:architecture
```

**范围外与回退**　不在生产执行恢复，不跨安装搬库。预览失败保持冻结，按同安装已验证恢复点回退。
