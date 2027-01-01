# T49 · 独立核验企业身份提供方与签发端

选择自建身份产品时，企业可独立登记应用、签发登录凭据并向各接入方交付撤权事件。

| 交付范围 | 独立身份 |
| --- | --- |
| 前置业务依赖 | 无 |
| 准入条件 | 仅自建独立身份产品时交付，接现有身份源可用同一组等价证明。 |

**必读**　[交付规则](../README.md#rules) · [统一权限系统与接入契约](../../设计/统一权限系统与接入契约.md#provider) · [OIDC与业务Token适配](../../设计/OIDC与业务Token适配.md) · [工程规范](../../../AGENTS.md)

## 代码落点与分工

- [独立身份入口](../../../apps/identity/src/main.ts)装配 [OIDC 签发](../../../apps/identity/src/protocol.ts)、[联合登录](../../../apps/identity/src/federation.ts)和 [IAM 管理](../../../apps/identity/src/manage.ts)。[目录授权](../../../apps/identity/src/entitlements.ts)按应用解析角色与拒绝项，[身份存储](../../../apps/identity/src/store.ts)维护签名密钥和协议状态，[事件投递](../../../apps/identity/src/delivery.ts)按接收方顺序补送。
- 新装 DB03 时，为工作台单独登记 `events[].authorityEpoch`、专用密钥和与登录回调同源的 `/api/enterprise/events`。代次须与接收端 `identityEvents.epoch` 和 `oidc.epoch` 一致。G 和旧工作台沿用原投递协议。
- 按[独立服务规范](../../../.agents/rules/services.md)核对[双应用、设备退出及 I8](../../../tests/authorization/identity.test.mjs)、[签发端约束](../../../tests/authorization/issuer.test.mjs)、[联合身份](../../../tests/authorization/federation.test.mjs)、[网关撤权补投](../../../tests/authorization/events.test.mjs)与[直投 Java 和 Hono、丢回执重试](../../../tests/platform/db03-identity.test.mjs)。

本地签发端提供 C 模式准入，采用独立回环安装。既有企业身份源仍须提交等价证明。

## 存储、接口与约束

- 按 IAM-2 核 `/iam/v1` 与元数据发现、授权码、签名密钥和注销端点。授权码一次性，回调地址精确匹配，客户端、主体、设备和受众分别绑定。企业已有能力允许等价映射。
- 独立证明 12 项身份关系与 4 项协议状态。按企业和应用复合隔离，I5 变更先记撤销再可靠送达，I8 声明在线核验和时效边界。

## 必测正反例

关联验收　[EA43–45](../01-identity-and-space.md#ea43) · [AC43–48](../02-mcp-gateway-and-reuse.md#ac43) · [DA01](../../设计/评审稿/数据库验收场景.md#da01)

1. 两个应用分别登录和退出。轮换签名密钥、断开订阅再补送，重复事件不重复生效。
2. 错应用、撤权前旧票、过期授权码、回调地址不符或漏送末条时不能签发新权限。检查日志和导出件无凭据。

## 完成定义

```sh
set -e
npm run authorization:check
npm run authorization:verify
npm run test:architecture
```

**范围外与回退**　不要求已有企业产品实现专用 I6，不并入 Mira 或 G 的库。退回已批准的签发配置时旧会话仍须重核。
