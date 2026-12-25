# T01 · 空库 DB03 核心底座与企业 OIDC 登录闭环

> **用法**：将本文件直接交给 AI 编码代理执行。本卡自包含全部范围、路径、契约、红线与验收命令；开工前请按「必读文档」核对边界，**严禁从本地仓库直接 `git push`**。

| 字段 | 内容 |
| --- | --- |
| 编号 / 阶段 | `T01` · 第一批（风险最高假设首验，优先启动） |
| 目标端 | `platform/v1/` · `apps/api-java` · `services/identity` · `apps/web` (`settings/access`) |
| 前置业务依赖 | 无 |
| 共用文件写锁 | `platform/v1/migrations/manifest.json`、`apps/api-java/src/main/java/io/mira/platform/Main.java`、`Database.java` |
| 并行提示 | 完成后解锁 `T02`、`T03`、`T04`、`T05`、`T06`、`T07` 六条主线 |

## 1. 一句话成品目标

脱离旧 NestJS，使 **`apps/api-java`（默认 `:58150`）从空库完成 DB03 核心初始化**，并联合 `services/identity`（或标准企业 OIDC 提供方）在 `apps/web` 跑通「浏览器访问 → OIDC 授权码 + PKCE S256 登录 → I2 在职 + I3 准入（B/C 档）→ 安全会话 Cookie → 退出（I7）与撤销水位（I5）阻断」的完整成品。

## 2. 必读权威文档与工程规范

- 目录与跨端边界：[.agents/rules/directories.md](../../.agents/rules/directories.md)
- Java 后端规范：[apps/api-java/AGENTS.md](../../apps/api-java/AGENTS.md)（注意 `pom.xml` 已开 `-Xlint` 且 `failOnWarning=true`）
- Vue 前端规范：[apps/web/AGENTS.md](../../apps/web/AGENTS.md)
- 身份与契约 SSOT：[docs/设计/统一权限系统与接入契约.md](../../docs/设计/统一权限系统与接入契约.md)、[docs/设计/OIDC与业务Token适配.md](../../docs/设计/OIDC与业务Token适配.md)（仅第 1–2 节）
- DB03 数据契约：[docs/设计/评审稿/企业接入数据库设计.md](../../docs/设计/评审稿/企业接入数据库设计.md)（**严禁照 `评审稿/逐表/` 中的废弃 `team_id` / `m_team` 建表**）

## 3. 精确代码落点与边界红线

- **数据库迁移与 DDL**：`platform/v1/migrations/`（新增有序迁移 SQL 并更新 `manifest.json`）及 `platform/v1/schema.md`
- **Java 控制面**（包 `io.mira.platform`）：
  - `Database.java`：空库安装、迁移版本登记、事务辅助（`Database.transaction`）
  - `EnterpriseIdentity.java`、`AuthorizationStore.java`、`AuthorityEvents.java`、`Permissions.java`：OIDC 发现校验、一次性登录事务、I2/I3/I5/I7 与 B/C 准入裁决
  - `Workbench.java`、`Main.java`：`/api/v1/session`、OIDC 登录起跳与回调、`/api/logout`、`/api/enterprise/events`
- **独立身份服务**：`services/identity/src/main.ts`、`protocol.ts`、`federation.ts`（确保支持本机联验所需的 OIDC + I2/I3/I5 端点）
- **前端入口**：`apps/web/src/modules/settings/access/index.vue`、`api.ts`、`public.ts`、`apps/web/src/composables/useSession.ts`
- **红线**：
  1. 绝不创建 `m_account(002)`、`m_team(008)`、`m_team_member(009)`、`m_invitation(011)`、`m_migration_batch(078)`、`m_migration_map(079)` 或任何 `team_id` 列；
  2. 不实现本地密码注册、改密、团队邀请码或故障时降级为本地登录；
  3. 登录流程绝不预取任何业务 Token，浏览器绝不保存明文凭据或可兑换令牌，仅持 `HttpOnly` 安全会话 Cookie；
  4. 远程调用（OIDC Discovery / JWKS / Token 换码 / I2/I3）必须在 `Database.transaction` 之外执行。

## 4. 数据库 / 存储契约（DB03 第一批核心表）

所有租户表以 `tenant_id` 非空为隔离根，时间戳统一为 **UTC 毫秒**（生效区间左闭右开 `[valid_from, expires_ms)`）：

- `m_installation(001)`：不可变 `install_id`、Schema 版本、依赖摘要、唯一写入者标识
- `m_tenant(005)`：`tenant_id`、`authority_epoch`（单调递增）、全局冻结与撤销水位
- `m_iam_binding(195)`：PK `(tenant_id, epoch)`，同一租户至多一条 `active`，存 `issuer_key`、`app_id`、`client_ref`、`audience`、`provider`、`discovery_hash`、`redirect_set_ref`、`profile (B|C)`、`contract_ver`、`state`
- `m_signin_attempt(196)`：PK `(tenant_id, state_hash)`，`state_hash` 跨租户唯一，原子单次认领（`consumed_ms`）、存 `nonce_hash`、`browser_hash`、`verifier_ref`、`return_key`、`expires_ms`
- `m_member(006)` & `m_principal(012)`：按 `(tenant_id, issuer_key, subject)` 映射稳定企业主体，绝不按邮箱/姓名/工号合并
- `m_login_session(003)`：按主体、客户端、设备、授权代次 `authority_epoch` 绑定，支持分设备与全局退出
- `m_membership_barrier(022)`：记录离职停用与复职修订，阻断旧代次复权
- `m_tenant_content(014)`：受控载荷统一保管（配置与核准证据摘要）

## 5. HTTP 接口与协议契约

- `GET /api/v1/auth/login`（或工作台启动未登录自动引导）：从安装受信配置解析租户/签发者，创建 `196` 事务，构造 `scope=openid` + PKCE S256 + `state` + `nonce` 跳转地址（禁止从请求参数或跳转 URL 动态选签发者）
- `GET /api/v1/auth/callback`：原子认领 `196` → 服务通道换码 → 校验签名、算法白名单、`iss/sub/aud/azp`、`exp/iat`、`nonce`（未知 `kid` 仅允许向原 JWKS 受控刷新一次）→ 核 I2 `active=true` 与 I3 `admitted=true` → 轮换写入 `003` 会话 Cookie，失败关闭该事务
- `POST /api/v1/session`：返回当前登录主体、租户、`profile (B|C)`、应用动作上限、授权修订与有效截止；未登录或会话失效返回 `401`
- `POST /api/logout`（I7）：幂等撤除本端 `003` 会话并断开依赖订阅；按上游能力返回「本端已退出」与「企业会话是否同步退出」真实状态
- `POST /api/enterprise/events`（I5）：验来源签名、受众与 `eventId` 持久去重；按 `scope`（企业冻结 / 主体停用 / 应用撤权 / 会话撤销）先落拒绝水位再回执；缺口或冲突先阻断

## 6. 核心业务规则

- **B 档（默认）**：企业下发 `admitted + roles[]`，Mira 将已登记角色映射为本地动作上限；未登记角色贡献零权限，**严禁**把首个登录者自动提为管理员。
- **C 档（按需）**：企业下发完整 `allow[]` 与 `deny[]`（分段未齐不得使用），未知动作默认无权，**显式拒绝优先于允许**。
- **接入切换**：修改 `195` 按 `tenant_id + expected_epoch` 乐观锁递增 `authority_epoch`，切换后旧会话、旧事件与旧缓存立即失效。

## 7. 前端界面与交互细节

- 修改 `apps/web/src/modules/settings/access/index.vue`：企业授权模式下隐藏或移除「团队邀请 / 注册 / 改密码」表单，仅展示「前往企业登录」、错误提示（无权准入 / 账号停用 / 身份源不可用）与账号信息跳转；
- 退出时清空前端会话缓存、断开活动 SSE 流并回到登录门控页；切换账号后用 `useLatest` 抛弃旧响应。

## 8. 必须编写并通过的测试用例

1. **Java 单元测试**（`apps/api-java/src/test/java/io/mira/platform/`，基于 `@TempDir`）：
   - 空库初始化 + 重开持久化校验（确认无 `m_team`/`team_id`）；
   - 登录事务原子认领与 `state`/`nonce` 重放拒绝、错 `iss`/`aud`/过期票/未知 `kid` 拒绝；
   - B 档未登记角色零权、C 档 `deny` 覆盖 `allow`、I5 撤权与 `authority_epoch` 递增后旧会话立拒；
   - I7 退出幂等及上游注销失败时本端仍强制失效。
2. **跨进程集成测试**（更新/补充 `tests/authorization/login.test.mjs`、`issuer.test.mjs`、`events.test.mjs`）：
   - Java 工作台独立对接 `services/identity` 完整跑通登录、B/C 准入、I5 停用、I7 退出。
3. **前端测试**（`apps/web/tests/integration/`）：
   - 核对未登录门控、登录失败反馈与退出清缓存。

## 9. 验收命令与完成定义（DoD）

```sh
mvn -f apps/api-java/pom.xml test
npm run platform:verify
npm run authorization:check
npm run typecheck -w @mira/web && npm run test:web && npm run test:architecture
```

- 上述命令全部退出码 0（Java 零编译警告）；
- 提供真实运行证据：空库表清单（无 `m_team` / `team_id`）、完整 OIDC 登录与 I5 撤权拦截日志。

## 10. 范围外约束

- 本卡**不做**业务空间创建/SP-1 同步（归 `T02`）、不做 6 组管理菜单重构（归 `T03`）、不做业务 Token 换票（归 `T08`）。
