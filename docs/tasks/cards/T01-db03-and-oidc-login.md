# T01 · 企业 OIDC 登录、准入、撤权与退出

员工通过企业登录进入原工作台，在企业撤权或本人退出后立即失去对应访问权。

| 交付范围 | Java · 身份 · Web |
| --- | --- |
| 前置业务依赖 | `T32` |
| 准入条件 | 依赖未齐只做隔离样例 |

**必读**　[交付规则](../README.md#rules) · [统一权限系统与接入契约](../../设计/统一权限系统与接入契约.md) · [OIDC与业务Token适配](../../设计/OIDC与业务Token适配.md) · [企业接入数据库设计](../../设计/评审稿/企业接入数据库设计.md) · [02-身份与团队](../../设计/技术设计/02-身份与团队/README.md) · [11-团队与平台设置](../../设计/交互设计/11-团队与平台设置/README.md) · [工程规范](../../../AGENTS.md)

## 代码落点与分工

- Java 的 [Identity](../../../apps/api-java/src/main/java/io/mira/platform/access/Identity.java) 处理回调、切换与退出，[Issuer](../../../apps/api-java/src/main/java/io/mira/platform/access/Issuer.java) 用 Spring Security 验签并核准入，[Authority](../../../apps/api-java/src/main/java/io/mira/platform/access/Authority.java) 处理撤权。Hono 对照[会话](../../../apps/api-hono/src/modules/access/identity.ts)和[撤权](../../../apps/api-hono/src/modules/access/authority.ts)。
- [企业登录页](../../../apps/web/src/modules/settings/access/components/EnterpriseLogin/index.vue)与[请求层](../../../apps/web/src/utils/request/platform.ts)管理浏览器会话。回归核对[双租户登录、退出及 I5](../../../tests/platform/db03-identity.test.mjs)、[旧授权库隔离](../../../tests/platform/db03-core.test.mjs)和[切换时取消旧请求](../../../apps/web/tests/integration/router/tenant-switch.integration.ts)。

本地由[独立签发端](T49-identity-provider.md)直投身份停用与应用撤权，分别核对恢复后重新登录的空间权限。C 模式只接受单份完整结果，分段结果拒绝生效，企业身份源另验。

## 存储、接口与约束

- 沿用 `GET /api/oidc/callback`，登录、退出、企业退出通知、事件和会话分别用 POST `/api/oidc`、`/api/logout`、`/api/backchannel/logout`、`/api/enterprise/events` 和 `/api/v1/session`。受信站内返回目标、PKCE S256、单次 `state/nonce`。`195` 每租户只允许一份活动配置。`196` 的 `state_hash` 跨租户唯一，绑定登录代次、浏览器和截止。原子认领一次后在事务外换码并校验签名、允许算法、`iss/sub/aud/azp`、时间和浏览器绑定。未知 `kid` 仅向原 JWKS 受控刷新一次。
- [Access](../../../apps/api-java/src/main/java/io/mira/platform/access/Access.java) 与身份处理器按 DB03 唯一权威记录核登录、会话和撤权。独立授权存储须登记安装号、迁移版本、写者和恢复水位。新装不要求旧团队配置，不自动建旧 `.authorization` 库或读取其会话。
- `005/006/012/014/022/195/196/003` 绑定租户、签发者、主体和身份代次。`006` 以 `(tenant_id, issuer_key, subject_key)` 核已验证身份，禁止靠姓名或邮箱合并。I2 查在职、I3 查应用准入。B 映射登记角色，C 待完整分段并以拒绝优先。登录不取业务票。浏览器只持安全会话 Cookie。
- I5 验签、验受众与事件号，先记拒绝水位再应答。I7 区分本端与企业退出。换源使旧代次失效，退出清缓存、关闭订阅，丢弃迟到响应。

## 必测正反例

关联验收　[BA07–09](../01-identity-and-space.md#ba07) · [EA01–12](../01-identity-and-space.md#ea01) · [DA01](../../设计/评审稿/数据库验收场景.md#da01)

1. 两个企业同名不同主体分别登录。B 未登记角色零权，C 拒绝覆盖允许，首位登录者不自动获得管理权。
2. 并发回调只签一份会话。错受众、过期、重放、准入残缺及身份服务失联均拒绝。模拟 I5 缺口和分设备退出，已退出会话无法再读。
3. 同安装两租户分别验旧授权库缺失和残留。撤权事务中断不得回成功，提交后丢应答再重开，重放同一事件只记一笔 `077`，旧会话仍拒绝。

## 完成定义

```sh
set -e
mvn -f apps/api-java/pom.xml test
npm run platform:verify
npm run authorization:verify
npm run typecheck -w @mira/web && npm run test:web && npm run build -w @mira/web
npm run test:architecture
```

**范围外与回退**　独立身份产品的提供方能力见 T49。登录失败时允许重开新事务，禁止切回本地密码、邀请或旧身份源。
