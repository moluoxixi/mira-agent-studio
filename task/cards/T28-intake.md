# T28 · 13 份原件分批备齐后一次确认

员工可先上传 12 份再补第 13 份，核齐清单并确认后只生成一笔正式任务。

| 交付范围 | Java · Web |
| --- | --- |
| 前置业务依赖 | `T12` |
| 准入条件 | F1–F3 单独开放后建表和联验，关闭时只验拒绝。 |

**必读**　[交付规则](../README.md#rules) · [17-文件与数据](../../docs/设计/技术设计/17-文件与数据/README.md) · [06-对话与任务](../../docs/设计/交互设计/06-对话与任务/README.md) · [分阶段实施清单](../../docs/设计/评审稿/分阶段实施清单.md#profiles) · [方案多维度审核报告](../../docs/设计/方案多维度审核报告.md) · [工程规范](../../AGENTS.md)

## 代码落点与分工

- [Java 准备单](../../apps/api-java/src/main/java/io/mira/platform/authoring/AuthoringIntake.java)和 [Hono 准备单](../../apps/api-hono/src/modules/authoring/intake.ts)按原号找回创建和上传回执。[准备页](../../apps/web/src/modules/resources/authoring/pages/platform/IntakeDesk.vue)按 12 + 1 份核对清单，确认后只受理一笔任务。
- F3 由 [Java 报表](../../apps/api-java/src/main/java/io/mira/platform/jobs/IntakeReport.java)和 [Hono 报表](../../apps/api-hono/src/modules/jobs/intake.ts)沿原任务逐份核对摘录与报表行。[任务核对页](../../apps/web/src/modules/workbench/tasks/components/IntakeReview/index.vue)只重整缺项所在批次，更新后的摘录须本人重新确认，再生成报表。
- 用[双端准备单用例](../../tests/platform/db03-intake.test.mjs)和[工作台交互](../../apps/web/tests/integration/authoring/db03-intake.integration.ts)核对缺件、取消、撤权及重放。本地覆盖本人上传的 UTF-8 文本原件，外部文档源的版本与撤权另验。

## 存储、接口与约束

- 仅 F1–F3 获准后启用 `139 m_intake`、`140 m_intake_line`、`141 m_intake_confirmation`。原件 `067`，使用 `135`，引用与结果谱系 `137/138`。逐份固定版本、长度、摘要、来源、权限与保留期限。
- `/api/v1/intakes/` 的创建、分批上传、核对、确认绑定主体、助手版和预期修订。确认时冻结清单并用 T12 的唯一提交事务受理。缺件标待补，不能先创建任务再等原件。

## 必测正反例

关联验收　[F1–F3 准备单](../../docs/设计/方案多维度审核报告.md#conditional-ux) · [BA31–32](../01-identity-and-space.md#ba31) · [G10](../03-agent-versions-and-sharing.md#g10) · [DA04](../../docs/设计/评审稿/数据库验收场景.md#da04)

1. 12 + 1 分批、重复上传同一批、补件后双击确认，只有一份冻结清单和一个任务。逐项从报表回查原件并反向核实。
2. 单批 13、摘要不符、旧窗口改稿、过期和中途失权均拒。确认前任务、模型、MCP 与沙箱创建计数全零。

## 完成定义

```sh
set -e
mvn -f apps/api-java/pom.xml test
npm run platform:verify
npm run typecheck -w @mira/web && npm run test:web && npm run build -w @mira/web
npm run test:architecture
```

**范围外与回退**　不放宽普通聊天或 Skill 限制。关闭后禁止新单，保留已受理版本和在途责任。
