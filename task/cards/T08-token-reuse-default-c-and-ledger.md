# T08 · 按业务系统或工具复用读票并分四笔账

同一用户连续查询两个获准工具时能减少取票，同时逐笔证明授权、目标访问和实际取票次数。

| 交付范围 | G · Web |
| --- | --- |
| 前置业务依赖 | `T07`、`T31` |
| 准入条件 | 依赖未齐只做隔离样例 |

**必读**　[交付规则](../README.md#rules) · [OIDC与业务Token适配](../../docs/设计/OIDC与业务Token适配.md#reuse) · [MCP统一授权网关](../../docs/设计/MCP统一授权网关.md) · [企业接入数据库设计](../../docs/设计/评审稿/企业接入数据库设计.md#reuse-storage) · [工程规范](../../AGENTS.md)

## 代码落点与分工

- [策略配置](../../services/gateway/src/config.ts)校验 A、C 和相容证明，[凭据服务](../../services/gateway/src/credentials.ts)经[适配器](../../services/gateway/src/adapters.ts)取票。[发件处理](../../services/gateway/src/dispatch.ts)逐笔核权，[网关账本](../../services/gateway/src/journal.ts)登记额度与计量，[策略编辑器](../../apps/web/src/modules/management/gateway/components/PolicyEditor/index.vue)展示版本和计数。
- [内部双工具用例](../../tests/authorization/internal-read.test.mjs)对照复用窗口，[跨日用例](../../tests/authorization/custody.test.mjs)核外部额度竞争，[DB03 库存查询](../../tests/platform/db03-enterprise-read.test.mjs)按发件代次关联控制面结算、网关回验和仓储实收。

本地计量使用独立回环服务和合成单价。企业相容证明与真实对账须另验。

## 存储、接口与约束

- `200` 按业务系统、环境、入口和身份模式维护独立策略，`202` 锁定受众和适配包。新建 `reuseMode` 预选 C，缺企业与适配包的相容证明不得发布 C。高敏、签发方绑工具或合规硬隔离须显式选 A。旧 `readGroup`、B、空值和未经批准的存量映射拒绝，给出重新确认入口。
- G 受控内存的候选键按租户、信任与授权代次、签发者、客户端、目标、范围、用途、主体及受托链等取交集。A 另含服务、工具、路由各自版本。入口票、许可、目标票与读窗口分开计时。`readReuseSeconds` 为 0–300 秒，命中不顺延。
- `084/203` 及双方指标分列 G 决策与内部回验、W 实收、I6 物理取得或命中、各方在线取证 HTTP 数。透传票为零，决策不缓存。先核 `160` 的发生键、主体、目标和唯一约束，T09 再接真实写入，读请求不伪造原单。
- 内部收费调用由 Mira 先过 [T31 首次计费检查](T31-budget-settlement.md#before-charge)并预留，按可信投递关联 G 调用号，缺证零发件。纯外部调用由 G 独立占额和对账，不读写 Mira 库。

## 必测正反例

关联验收　[AC85–96](../02-mcp-gateway-and-reuse.md#ac85) · [AC113](../02-mcp-gateway-and-reuse.md#ac113) · [AC134](../02-mcp-gateway-and-reuse.md#ac134) · [MC20](../02-mcp-gateway-and-reuse.md#mc20) · [DA12](../../docs/设计/评审稿/数据库验收场景.md#da12)

1. 同一内部主体、相容读范围、冷启动、窗口 300 秒，串行 R1→R2→R1。C 取 1 命中 2，A 取 2 命中 1，窗口 0 取 3。三组决策、回验、W 实收均各 3。
2. 换租户、应用、委托链、受众或授权修订不命中。失效票或凭据轮换立即封旧代。500 次成功内部调用须有 500 次回验与目标访问，不能用命中数推断授权端总请求。
3. 外部调用取票期间跨 UTC 日，登记发送意图时同事务释放已证未发的旧日预留并竞争新日额度。失败时零发送、零新日扣额。票与复用窗口各按原截止核验，跨日不重置。

## 完成定义

```sh
set -e
npm run authorization:check
npm run authorization:verify
npm run typecheck -w @mira/web && npm run test:web && npm run build -w @mira/web
npm run test:architecture
```

**范围外与回退**　并发和刷新独立验 T23。关闭读复用后逐笔取票，不能恢复旧读组或改变可用工具。
