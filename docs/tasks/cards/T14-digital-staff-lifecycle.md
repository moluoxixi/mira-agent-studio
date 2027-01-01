# T14 · 数字员工试岗、人工记忆与事项交接

主管能核验指定工号的试岗交付物，管理员确认上岗后才能接收日常委托。

| 交付范围 | Java · Web · 领域 |
| --- | --- |
| 前置业务依赖 | `T24` |
| 准入条件 | 依赖未齐只做隔离样例 |

**必读**　[交付规则](../README.md#rules) · [13-数字员工](../../设计/技术设计/13-数字员工/README.md) · [07-数字员工](../../设计/交互设计/07-数字员工/README.md) · [企业接入数据库设计](../../设计/评审稿/企业接入数据库设计.md) · [14-审批与回执](../../设计/技术设计/14-审批与回执/README.md) · [工程规范](../../../AGENTS.md)

## 代码落点与分工

- [Java 岗位](../../../apps/api-java/src/main/java/io/mira/platform/staff/Staff.java)和[事项](../../../apps/api-java/src/main/java/io/mira/platform/staff/StaffCases.java)核对试岗交付、主管验收和独立上岗确认。Hono 分别处理[岗位交接](../../../apps/api-hono/src/modules/staff/lifecycle.ts)、[事项轮次](../../../apps/api-hono/src/modules/staff/cases.ts)和[人工记忆](../../../apps/api-hono/src/modules/staff/memory.ts)。
- [数字员工页](../../../apps/web/src/modules/workbench/staff/pages/platform/index.vue)按职责展示事项、记忆和接管提示。[岗位用例](../../../tests/platform/db03-staff.test.mjs)和[工作台测试](../../../apps/web/src/modules/workbench/staff/plan.test.ts)核对补件沿用事项、旧记忆失效、交接后原派工和私有材料不可用。

## 存储、接口与约束

- `126/127` 固定工号、主管、派工身份和精确 Agent 发布版，`128/129/130` 关联事项、各次任务及人工处置。`131` 仅由有权人维护并记录核实依据。交接走 `075`。
- `/api/v1/staff/` 支持档案、试岗核验、上岗、停用与交接，`cases` 支持交办、补件、续办、结案，`memories` 支持按权增改删。试岗不能启动日常计划、私人委托或协办。
- 交接只转移责任。再次派工重新核准材料、处理人和接收方，不能恢复前任授权、会话盘或私有记忆。

## 必测正反例

关联验收　[BA52–53](../01-identity-and-space.md#ba52) · [G03](../03-agent-versions-and-sharing.md#g03) · [X19](../03-agent-versions-and-sharing.md#x19) · [DA11](../../设计/评审稿/数据库验收场景.md#da11)

1. 新建工号 → 试岗交办 → 补充资料 → 主管验收 → 管理员确认上岗。事项能追到每次任务和人工核验依据。
2. 换用他人工号成果、跳过试岗、模型自写记忆、岗位参与发布审核或试点均拒。原主管离职后旧动作与交接链接不能继续使用。

## 完成定义

```sh
set -e
mvn -f apps/api-java/pom.xml test
npm run platform:verify
npm run authorization:verify
npm run typecheck -w @mira/web && npm run test:web && npm run build -w @mira/web
npm run test:skills && npm run test:contracts && npm run test:contract
npm run test:architecture
```

**范围外与回退**　周期计划见 T30。停用后只处理原有在途责任，不借管理员身份代办。
