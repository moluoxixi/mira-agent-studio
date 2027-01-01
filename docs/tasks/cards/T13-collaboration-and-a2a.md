# T13 · A 委托 B 时控制权限、循环和子运行

采购助手 A 可以请库存助手 B 复核，但不能借 B 作者的权限查库或重复执行同一委托。

| 交付范围 | Java · Web · G |
| --- | --- |
| 前置业务依赖 | `T24`、`T27` |
| 准入条件 | 依赖未齐只做隔离样例 |

**必读**　[交付规则](../README.md#rules) · [12-协作与A2A](../../设计/技术设计/12-协作与A2A/README.md) · [21-跨模块调用链](../../设计/技术设计/21-跨模块调用链/README.md) · [06-对话与任务](../../设计/交互设计/06-对话与任务/README.md) · [沙箱生命周期与会话恢复](../../设计/沙箱生命周期与会话恢复.md#journey) · [工程规范](../../../AGENTS.md)

## 代码落点与分工

- [Java 协作](../../../apps/api-java/src/main/java/io/mira/platform/collaboration/Collaboration.java)与 [Hono 协作](../../../apps/api-hono/src/modules/collaboration/collaboration.ts)按助手身份判环，按发布版、授权依据和顺序复核。[Java 子运行](../../../apps/api-java/src/main/java/io/mira/platform/collaboration/ChildRuns.java)与 [Hono 子运行](../../../apps/api-hono/src/modules/collaboration/children.ts)记录子实例的占用、等待和释放。
- [草稿资源](../../../apps/web/src/modules/workbench/agent/components/DraftResources/index.vue)配置顺序和必经项，[任务详情](../../../apps/web/src/modules/workbench/tasks/pages/db03/index.vue)分列父子费用与释放状态。[协作用例](../../../tests/platform/db03-collab.test.mjs)核对撤权、原委托续办和必经复核。[任务详情交互](../../../apps/web/tests/integration/tasks/db03-transport.integration.ts)另核断流补读、迟到帧与失权清屏。本地只传回限定结论，跨节点隔离另验。

## 存储、接口与约束

- `061` 冻结 A、B 精确版本、允许传递和返回的字段、必经顺序及终止条件。`/api/v1/agents/collab/list` 列出可委托对象，`/api/v1/agents/collab/read` 查本任务的复核记录。保存草稿与发布时按稳定身份判环，运行时再验授权和深度。
- `096/098` 记录委托与回执，父运行加委托号、任务加逻辑步骤及发生序号都要防重。B 有独立 `097`、工作区、实例租约与费用，沿用原任务的任务租约，不能改用维护者身份。
- 先核原主体和整条受托链。B 等同意时父子都要保存释放，回调只更新授权。按原等待续办，子运行结清后再按权限返回最少结果。

## 必测正反例

关联验收　[MV09–10](../03-agent-versions-and-sharing.md#mv09) · [X12](../03-agent-versions-and-sharing.md#x12) · [SA44–46](../04-sandbox-and-recovery.md#sa44) · [DA06](../../设计/评审稿/数据库验收场景.md#da06)

1. A v1 调 B v2，B 发布 v3 不改旧边。相同委托重放只建一次，改变内容冲突。任务页能区分父子费用、等待和释放状态。
2. A v1 → B v2 → A v3 在发布与执行均拒。B 失权、作者权限更高、必经复核超时或父任务取消时均不可多发或多交付。

## 完成定义

```sh
set -e
mvn -f apps/api-java/pom.xml test
npm run platform:verify
npm run authorization:verify
npm run typecheck -w @mira/web && npm run test:web && npm run build -w @mira/web
npm run test:integration
npm run test:architecture
```

**范围外与回退**　纯远端委托见 T29。禁用失效协作边，必经步骤不得改成可选。
