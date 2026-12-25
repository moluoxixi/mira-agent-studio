# T14 · 数字员工全生命周期：工号、试岗上岗、长期记忆、周期计划与派工

> **用法**：直接交给 AI 编码代理执行。严禁本地 `git push`。

| 字段 | 内容 |
| --- | --- |
| 编号 / 阶段 | `T14` · 第五批（依赖 `T09`, `T11`, `T12`） |
| 目标端 | `platform/v1/` · `apps/api-java` · `packages/domain` · `apps/web` (`workbench/staff`) |
| 前置业务依赖 | `T09`, `T11`, `T12` |
| 共用文件写锁 | `apps/web/src/modules/workbench/staff/`、`apps/api-java/.../AssignedInventory.java` |

## 1. 一句话成品目标

在 `apps/api-java` 与 `apps/web` 完整落地**数字员工（Digital Staff）**全生命周期：独立工号与主管绑定 → 试岗交付物人工核验与正式上岗 → 人工维护长期记忆 → 交办岗位工作与私人限时委托 → 周期计划与业务事件触发 → 独立岗位派工与换版防重执行。

## 2. 必读权威文档与工程规范

- 数字员工技术与交互：[docs/设计/技术设计/13-数字员工/README.md](../../docs/设计/技术设计/13-数字员工/README.md) · [docs/设计/交互设计/07-数字员工/README.md](../../docs/设计/交互设计/07-数字员工/README.md)
- 岗位派工与委托边界：[docs/设计/MCP统一授权网关.md](../../docs/设计/MCP统一授权网关.md)（定时盘点数字员工行） · [docs/设计/统一权限系统与接入契约.md](../../docs/设计/统一权限系统与接入契约.md)
- 现有领域与测试参考：[packages/domain/src/staff.ts](../../packages/domain/src/staff.ts) · [tests/authorization/assignments.test.mjs](../../tests/authorization/assignments.test.mjs)

## 3. 精确代码落点与边界红线

- **SQL 迁移**：DB03 领域 12 全部 8 项——`m_staff(126)`、`m_staff_assignment(127)`（固定精确 `059` Agent 版本与独立岗位派工）、`m_staff_memory(128)`、`m_staff_case(129)`、`m_staff_plan(130)`、`m_staff_event_rule(131)`、`m_staff_delegation(132)`、`m_staff_handover(133)`
- **Java 控制面**：新建/扩展 `io.mira.platform.staff`（`StaffService.java`、`StaffCases.java`、`StaffMemory.java`、`StaffPlans.java`、`StaffStore.java`）并协同 `AssignedInventory.java`、`Main.java`
- **前端**：`apps/web/src/modules/workbench/staff/` 全部组件（`EmployeeRoster`、`ProfileForm`、`TrialSteps`、`MemoryList/Form`、`CaseList/View`、`ContinueCase`、`PlanList`、`EmployeeAssignment`、`EmployeeHandover`、`StaffReport`）对接 Java 平台接口
- **红线**：
  1. **默认先试岗，严禁跳过核验直接上岗**：未通过主管/管理员核验本工号试岗交付物并「确认上岗」前，禁止启用周期计划、业务事件、数字员工协办或同事私人委托；
  2. **定时运行绝不借创建人历史登录**：定时盘点或事件触发必须使用**企业认可的独立岗位派工**或**本人对本任务的限时委托**（启动前固定其中一种）；委托过期自动暂停，换版或跨规则交界处同一时段/同一事件只能受理一次；
  3. **长期记忆由人维护**：严禁模型自动将未核实内容写入长期记忆；
  4. **固定精确 Agent 版本**：数字员工复用多个已发布 Agent 时必须绑定精确版本号，不随空间默认切换而暗自换版，且禁止把数字员工放入试点名单；
  5. **主管/负责人变更交接**：支持工作记录与在途事项交接（`133`），离职后不恢复旧审批身份。

## 4. HTTP 接口契约

- `POST /api/v1/staff/list | create | updateProfile | verifyTrial | onboard | suspend | handover`
- `POST /api/v1/staff/memories/list | add | update | remove`（记录维护人与核实依据）
- `POST /api/v1/staff/cases/create | list | get | continueCase | closeCase`（区分 `duty` 岗位工作与 `personal_delegation` 私人限时委托）
- `POST /api/v1/staff/plans/save | toggle | triggerOnce` & `POST /api/v1/staff/assignments/bind`（绑定精确 Agent 版、岗位/委托身份与换版生效时点）

## 5. 必测用例（正例 + 反例）

1. **完整上岗与办案**：创建数字员工（试岗态）→ 录入 1 条核实过的长期记忆 → 交办岗位工作 → 补资料续办 → 主管核验交付物确认结案 → 管理员确认上岗 → 启用周期计划与同事限时委托；
2. **试岗门禁反例**：试岗态尝试启用周期计划、业务事件或私人委托返回 `403`；
3. **身份与派工防越界**：定时计划在创建人退出登录后，凭独立企业岗位派工仍可按岗位范围执行；改为个人限时委托后，委托到期立即暂停且零发件；
4. **换版交界防重**：计划换版在生效时间边界不重复触发同一时段任务；切换空间默认 Agent 版本不影响数字员工原固定版本；
5. **前端与授权回归**：跑通 `tests/authorization/assignments.test.mjs` 与 `apps/web/tests/integration/staff/*.integration.ts`。

## 6. 验收命令与完成定义（DoD）

```sh
mvn -f apps/api-java/pom.xml test
npm run authorization:check
npm run platform:verify
npm run typecheck -w @mira/web && npm run test:web && npm run test:architecture
```

- 全部通过，浏览器完整走通「创建试岗 → 长期记忆 → 交办结案 → 上岗 → 周期计划」演示。

## 7. 范围外约束

- 企业自身岗位体系的维护留在企业权限/HR 系统，Mira 只核验企业认可的岗位身份与派工证明。
