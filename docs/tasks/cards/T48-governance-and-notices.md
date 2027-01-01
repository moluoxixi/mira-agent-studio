# T48 · 从告警追到原单，按现权交接和提醒

值班人能从一条异常追到责任、费用、原单和处置进度，接班人按自己的权限处理。

| 交付范围 | Java · Web |
| --- | --- |
| 前置业务依赖 | `T24`、`T27` |
| 准入条件 | 依赖未齐只做隔离样例 |

**必读**　[交付规则](../README.md#rules) · [19-日志与治理](../../设计/技术设计/19-日志与治理/README.md) · [18-用量与预算](../../设计/技术设计/18-用量与预算/README.md) · [12-用量日志与恢复](../../设计/交互设计/12-用量日志与恢复/README.md) · [21-跨模块调用链](../../设计/技术设计/21-跨模块调用链/README.md) · [工程规范](../../../AGENTS.md)

## 代码落点与分工

- [Java 追溯](../../../apps/api-java/src/main/java/io/mira/platform/governance/GovernanceTrace.java)和 [Hono 追溯](../../../apps/api-hono/src/modules/governance/trace.ts)按现权关联任务、原单与费用。[Java 处置](../../../apps/api-java/src/main/java/io/mira/platform/governance/GovernanceLog.java)和 [Hono 处置](../../../apps/api-hono/src/modules/governance/log.ts)核交接对象的查看与处置权，交接后旧通知失效。登记修复后须由另一人复核，再明确结案。
- [治理事项](../../../apps/web/src/modules/management/governance/pages/platform/index.vue)、[原单追溯](../../../apps/web/src/modules/management/runs/pages/platform/index.vue)与[待办通知](../../../apps/web/src/modules/workbench/inbox/pages/platform/index.vue)分开核权。[Java 提醒](../../../apps/api-java/src/main/java/io/mira/platform/governance/GovernanceReminders.java)和 [Hono 提醒](../../../apps/api-hono/src/modules/governance/reminders.ts)在响应丢失后只查原投递号。对照[治理回归](../../../tests/platform/db03-governance.test.mjs)和[页面交互](../../../apps/web/tests/integration/governance/db03-management.integration.ts)核对交接、复核和重放。外部提醒仅用本机回环接收端。

## 存储、接口与约束

- `073–077` 跟踪影响、复核、交接与决定，`174–181` 记录日志策略、批次、缺口、扫描与异常保全，关联 `167–173/188–194`。脱敏追踪号贯穿任务、版本、授权、调用、交付和账单。按当前权限分别查询摘要、明细与导出。
- `153/154/156–159` 记录已读、路线、同意、待发、回执与导出。收到提醒只提供定位，打开时重验。原意图有唯一键，响应丢失先核接收方状态。交接转责任不转身份。

## 必测正反例

关联验收　[BA58–59](../01-identity-and-space.md#ba58) · [G07](../03-agent-versions-and-sharing.md#g07) · [G12](../03-agent-versions-and-sharing.md#g12) · [DA18](../../设计/评审稿/数据库验收场景.md#da18)

1. 从一次超预算和一次业务待核反查受理、原号和计量。日志断档明确显示缺口，重启扫描不重复通知。换岗后新负责人能定位获准事项。
2. 无正文权的管理者、付款方不得导出原文或由相邻汇总推断私稿。停用通道、撤回同意、旧链接和重复回执不扩大可见性，日志无凭据。

## 完成定义

```sh
set -e
mvn -f apps/api-java/pom.xml test
npm run platform:verify
npm run typecheck -w @mira/web && npm run test:web && npm run build -w @mira/web
npm run test:architecture
```

**范围外与回退**　不可用通知回执代替业务终态。异常时停止外发，站内保留待办，已发提醒按原号查。
