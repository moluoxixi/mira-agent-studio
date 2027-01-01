# T16 · 网页私有预览、空间发布与访客只读查询

作者先私下预览看板，再发给指定空间，两位访客打开同一地址只看到各自获准库存。

| 交付范围 | Java · G · Web |
| --- | --- |
| 前置业务依赖 | `T12`、`T08` |
| 准入条件 | 网页范围、审核职责和隔离获准后按 F4–F5 开放。 |

**必读**　[交付规则](../README.md#rules) · [17-文件与数据](../../设计/技术设计/17-文件与数据/README.md) · [10-资源广场与授权](../../设计/交互设计/10-资源广场与授权/README.md) · [分阶段实施清单](../../设计/评审稿/分阶段实施清单.md#profiles) · [待决定事项](../../设计/README.md#pending) · [工程规范](../../../AGENTS.md)

## 代码落点与分工

- [Java 网页](../../../apps/api-java/src/main/java/io/mira/platform/authoring/AuthoringSites.java)和 [Hono 网页](../../../apps/api-hono/src/modules/authoring/sites.ts)分开校验预览、发布审核与撤回。[工作台外框](../../../apps/web/src/modules/resources/authoring/pages/platform/SiteDesk.vue)只向[隔离预览页](../../../apps/web/public/site-frame.html)传递核准页面。[Java 库存查询](../../../apps/api-java/src/main/java/io/mira/platform/enterprise/EnterpriseOrders.java)和 [Hono 库存查询](../../../apps/api-hono/src/modules/enterprise/site.ts)以当前访客身份经网关查数。
- [网页回归](../../../tests/platform/db03-sites.test.mjs)和[跨窗隔离](../../../apps/web/tests/integration/authoring/db03-sites.integration.ts)核对私有访问、独立审核、字段限制与撤回。[双门店回环用例](../../../tests/platform/db03-enterprise-read.test.mjs)让同一租户的两位访客用相同请求号查询同一发布页，逐人核对网关身份、仓储记录和库存。真实门店映射和企业授权另验。

## 存储、接口与约束

- F4–F5 按批准组合引入 `142 m_site`、`143 m_site_version`、`144 m_site_edit`、`145 m_site_publication`，关联 `026/058`。只开预览时不可越过编辑或发布开关。
- `/api/v1/sites/` 的保存草稿、获取预览、确认发布与撤销绑定来源版本、操作者和预期修订。独立源、受限 iframe 与 CSP 隔离自由脚本。受信外框通过 `/api/v1/sites/query` 按当前访问者、页面版本、工具和字段投影查数，原始数据不进入自由脚本。
- 匿名、公共空间、业务写默认关闭。若另行开放静态样张，链接单向存证，限时可撤，换内容换链接，始终禁用企业工具。

## 必测正反例

关联验收　[F5 公开边界](../../设计/方案多维度审核报告.md#conditional-ux) · [X23](../03-agent-versions-and-sharing.md#x23) · [DA13](../../设计/评审稿/数据库验收场景.md#da13)

1. 甲预览，乙访问私有地址被拒。发布后两人分别看到自己的门店，G 可核对真实主体，撤回后旧地址和缓存均不可读。
2. 匿名、过期、伪造跨窗消息、借作者身份、跨源读取工作台会话和越权字段均拒绝，未开放时不生成真实网页资产。

## 完成定义

```sh
set -e
mvn -f apps/api-java/pom.xml test
npm run platform:verify
npm run authorization:verify
npm run typecheck -w @mira/web && npm run test:web && npm run build -w @mira/web
npm run test:architecture
```

**范围外与回退**　AI 改版归 T34。网页写入若另批须另履行 T24。回退只撤本次发布，源稿和历史审批保留。
