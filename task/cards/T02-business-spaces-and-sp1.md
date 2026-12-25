# T02 · 业务空间二选一模式（手动 / 企业推送 SP-1）与成员角色管理

> **用法**：直接交给 AI 编码代理执行。严禁本地 `git push`。

| 字段 | 内容 |
| --- | --- |
| 编号 / 阶段 | `T02` · 第二批（`T01` 完成后可与 `T03`、`T04`、`T07` 并发推进） |
| 目标端 | `platform/v1/` · `apps/api-java` · `apps/web` (`settings/team` → 空间与资源权限 / 企业接入) |
| 前置业务依赖 | `T01` |
| 共用文件写锁 | `apps/web/src/router/`（与 `T03` 轻度重叠，建议错开合入路由声明） |

## 1. 一句话成品目标

实现租户级**业务空间平级模型（`m_space(198)` + `m_space_member(199)`）**，支持在「手动创建」与「企业消息同步（SP-1）」之间互斥二选一、带差异预览的安全切换、空间角色与负责人补任，并将前端原「团队与权限」收敛为「管理 → 企业接入（空间模式）」与「管理 → 空间与资源权限」。

## 2. 必读权威文档与工程规范

- 空间契约 SSOT：[docs/设计/业务空间与成员消息.md](../../docs/设计/业务空间与成员消息.md)
- 菜单与操作：[docs/设计/企业接入与管理菜单.md](../../docs/设计/企业接入与管理菜单.md) · [docs/设计/交互设计/11-团队与平台设置/README.md](../../docs/设计/交互设计/11-团队与平台设置/README.md)（第 03 节）
- 数据契约：[docs/设计/评审稿/企业接入数据库设计.md](../../docs/设计/评审稿/企业接入数据库设计.md)（`198/199/068/066`）
- 规范：[apps/api-java/AGENTS.md](../../apps/api-java/AGENTS.md) · [apps/web/AGENTS.md](../../apps/web/AGENTS.md)

## 3. 精确代码落点与边界红线

- **Java 控制面**（`apps/api-java/src/main/java/io/mira/platform/`）：
  - `Directory.java`、`DirectorySnapshot.java`、`Workspace.java`、`Permissions.java`、`Main.java`
  - 新增/扩展空间管理、SP-1 推送接收与去重、模式切换预览与提交、负责人补任服务
- **SQL 迁移**：`platform/v1/migrations/` 新增 `m_space(198)`、`m_space_member(199)`、`m_tenant_settings(068)`（含 `space_mode` 与 `space_mode_rev`）、`m_inbox_event(066)`（SP-1 消息去重）
- **前端**：
  - 重构 `apps/web/src/modules/settings/team/`（拆出企业接入空间模式配置与空间/成员/角色管理界面）
  - 复用 `apps/web/src/modules/workbench/directory/` 作为受限人员选择器（绝不可编辑企业通讯录）
- **红线**：
  1. 空间之间**完全平级**，无父子继承、无部门树同步、无定时拉取任务、无邀请码或自助加入；
  2. 成员关系仅代表空间归属，**绝不授予**应用准入、资源使用权或企业业务权；
  3. 推送模式下严禁前端或后端允许手动改空间名或增删成员；同步故障时严禁自动降级回手动编辑。

## 4. 数据库 / 存储契约

- `m_space(198)`：PK `(tenant_id, space_id)`，含 `external_ref`（SP-1 稳定外键，租户内唯一）、`name`、`source_mode (manual|sp1)`、`owner_member_id`（可空，负责人失权时置为待认领 `claim_pending`）、`state`、`rev`
- `m_space_member(199)`：PK `(tenant_id, space_id, member_id, membership_epoch)`，记录成员在空间内的稳定关系代次与空间角色（`space_admin` / `editor` / `publisher` / `member`）；退后重入递增 `membership_epoch`，**不复活**旧办件与旧审批身份
- `m_tenant_settings(068)`：保存租户唯一 `space_mode (manual|sp1)`、`space_mode_rev`、受信来源标识、最后收到与最后生效 SP-1 修订号、缺口与有效截止
- `m_inbox_event(066)`：按 `(tenant_id, source_key, event_id)` 持久去重 SP-1 推送事件，拒绝迟到旧修订与旧模式写入

## 5. HTTP 接口契约

- `POST /api/v1/spaces/list | create | update | assignOwner | memberAdd | memberRemove | roleUpdate`
  - 推送模式下 `create / update(name) / memberAdd / memberRemove` 返回 `403 SPACE_MANAGED_BY_ENTERPRISE`
  - `assignOwner` 仅限具备补任权的租户管理员操作，且候选人必须为当前有效空间成员（普通空间管理员自任返回 `403`）
- `POST /api/v1/spaces/mode/preview`：核验 `expectedModeRev`、目标来源与完整首批快照，返回映射表、未匹配项、成员增减、受影响负责人、在途授权与未决影响，生成短期 `previewToken`
- `POST /api/v1/spaces/mode/commit`：凭未过期的 `previewToken` + `expectedModeRev` 原子切换模式并递增 `space_mode_rev`；过期预览或并发冲突返回 `409`
- `POST /api/v1/directory/events`（SP-1 推送入口）：验签、验序、去重；缺口或快照不完整时暂停应用并记录可复制的脱敏补发事件号

## 6. 前端界面与交互细节

- **「管理 → 企业接入 → 业务空间管理方式」**：仅「手动创建」「企业消息同步」两个互斥单选项；切模式弹窗展示完整差异预览，取消则原地不动；消息模式展示来源、最后生效修订、缺口、有效截止与脱敏补发编号，**无定时同步计划或组织树页**。
- **「管理 → 空间与资源权限」**：推送模式下空间名与成员增删按钮置灰禁用，由可聚焦、可悬停的外层容器承载 Tooltip 说明「由企业维护，请在企业侧调整」；负责人失权时顶部提示待认领并禁用新增操作。

## 7. 必测用例（正例 + 反例）

1. 手动建空间、选已核负责人、加减成员、分配角色全流程；
2. 切 SP-1 推送模式：完整差异预览 → 确认切换 → 成员变只读 → 角色仍可在 Mira 调整；
3. **反例**：推送模式调接口强行改名/加人被 `403` 拒；过期预览/乱序修订/缺口消息被拒；负责人离职后普通空间管理员自任被拒、仅租户管理员可补任；员工移出后重入生成新 `membership_epoch` 且不恢复旧授权；切换模式无法绕过已生效的 I5 撤权。

## 8. 验收命令与完成定义（DoD）

```sh
mvn -f apps/api-java/pom.xml test
npm run platform:verify
npm run typecheck -w @mira/web && npm run test:web && npm run test:architecture
```

- 全部通过且 `tests/platform/directory.test.mjs` 覆盖 SP-1 与手动模式切换反例。

## 9. 范围外约束

- 本卡**不做**跨空间资源授权与接收（归 `T11`）、不做全局 6 组侧栏重构（归 `T03`）。
