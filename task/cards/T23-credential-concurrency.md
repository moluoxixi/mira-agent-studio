# T23 · 并发取票、刷新互斥和撤权截止

并发读取能共用一次合格的物理取票，每个等待者仍独立取消、核权和计额。

| 交付范围 | G · 身份 |
| --- | --- |
| 前置业务依赖 | `T08` |
| 准入条件 | 依赖未齐只做隔离样例 |

**必读**　[交付规则](../README.md#rules) · [OIDC与业务Token适配](../../docs/设计/OIDC与业务Token适配.md#refresh) · [OIDC与业务Token适配](../../docs/设计/OIDC与业务Token适配.md#dispatch) · [企业接入数据库设计](../../docs/设计/评审稿/企业接入数据库设计.md#reuse-storage) · [工程规范](../../AGENTS.md)

## 代码落点与分工

- [凭据服务](../../services/gateway/src/credentials.ts)按候选键合并读取并跟踪每个等待者，[刷新处理](../../services/gateway/src/rotation.ts)约束单代轮换，[在线取证](../../services/gateway/src/provider.ts)和[撤权收件](../../services/gateway/src/events.ts)限制有效期。身份端由[协议层](../../services/identity/src/protocol.ts)和[授权存储](../../services/identity/src/store.ts)维护刷新族。
- [并发取票用例](../../tests/authorization/custody.test.mjs)核双工具冷读、取消、等待上限与证据截止，[刷新用例](../../tests/authorization/refresh.test.mjs)核双网关竞争、超时和旧代失效，[多副本用例](../../tests/authorization/replicas.test.mjs)核独立进程防重。

本地轮换限启用共享保管的门户 OAuth 库存读，企业保管方和跨主机时效另验。

## 存储、接口与约束

- `coalesceReads` 默认为关，单实例同候选键合并，限定等待数和总并发。`084` 每次调用独立，`203` 留非密事件。刷新按签发者、客户端、授权族及代次互斥。跨实例由受信保管方或目标保障单次消费。
- `evidenceReuseSeconds` 默认 0，低风险读按 I8 和撤权预算 Δ 取最早截止。写、高敏及来源修订变化强制在线。刷新不明只核原轮，不据此弹补授权或重复签发。

## 必测正反例

关联验收　[AC97–108](../02-mcp-gateway-and-reuse.md#ac97) · [AC117–128](../02-mcp-gateway-and-reuse.md#ac117) · [DA12](../../docs/设计/评审稿/数据库验收场景.md#da12)

1. 屏障固定 20 次冷读，两工具各 10 次。关合并且都在取票前未命中时取 20 次。开合并 A 取 2 跟随 18，C 取 1 跟随 19。均有 20 笔独立实收和计额。
2. 首人取消不影响仍合格者，全退后迟到响应不回填。双副本争刷新只有一方成功，注入撤权、超时、过期边界和 `invalid_token` 后旧票不可再领。

## 完成定义

```sh
set -e
npm run authorization:check
npm run authorization:verify
npm run test:architecture
```

**范围外与回退**　不合并业务发件，不跨副本共享明文缓存。关闭优化后回到逐笔在线核验，保留撤销水位。
