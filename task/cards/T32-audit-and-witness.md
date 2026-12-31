# T32 · 让关键变更可追查，旧快照不能恢复旧权

在首次增权或外发前，能用独立记录判断某次撤权、审批或原号发件是否已发生。

| 交付范围 | Java · 见证 |
| --- | --- |
| 前置业务依赖 | `T00` |
| 准入条件 | 依赖未齐只做隔离样例 |

**必读**　[交付规则](../README.md#rules) · [全平台数据库设计](../../docs/设计/评审稿/全平台数据库设计.md#recovery-cut) · [分阶段实施清单](../../docs/设计/评审稿/分阶段实施清单.md#profiles) · [19-日志与治理](../../docs/设计/技术设计/19-日志与治理/README.md) · [20-部署与恢复](../../docs/设计/技术设计/20-部署与恢复/README.md) · [工程规范](../../AGENTS.md)

## 代码落点与分工

[Java 审计](../../apps/api-java/src/main/java/io/mira/platform/access/Access.java)和 [Hono 审计](../../apps/api-hono/src/modules/access/access.ts)关联主体、动作、请求及摘要。[Java 见证](../../apps/api-java/src/main/java/io/mira/platform/core/Witness.java)与 [Hono 见证](../../apps/api-hono/src/modules/core/witness.ts)独立检查恢复截止。按[恢复手册](../../spec/control/operations.md#db03-同安装隔离恢复)和[过期副本用例](../../tests/platform/db03-core.test.mjs)复核旧快照。演练库只用本地见证，正式保全和备份证明由受信系统提供。

## 存储、接口与约束

- 部署决定 `076`、租户动作 `077`、恢复动作 `080` 各有归属。按所属安装或租户、主体、动作和原号去重，摘要不同返回 `409`。事务内写决定、证据索引和待发意图。事务外取得独立 `082/083` 或等价设施的连续见证和可信截止。
- 首次成员增权、停用或知识源绑定前，按[跨批前置](../../docs/设计/评审稿/分阶段实施清单.md#early)核适用的保全、备份与独立恢复证据，必要时前置 T33 对应存储或等价设施。缺证仍执行本地拒绝，冻结相关增权和绑定。
- 先提交本地拒绝水位，见证缺失时冻结相关增权、接管与发件，允许受限核对。只返回结果码、脱敏关联号和缺口，不存可兑换凭据。

## 必测正反例

关联验收　[EA09–12](../01-identity-and-space.md#ea09) · [EA37–42](../01-identity-and-space.md#ea37) · [G02](../03-agent-versions-and-sharing.md#g02) · [DA16](../../docs/设计/评审稿/数据库验收场景.md#da16)

1. 撤权后载入较旧副本，按独立截止发现差异，旧写入者与旧权限都无效。重复同一事件只记一次。
2. 断开见证、模拟回执丢失和同号异文。核本地撤权仍生效，外发计数为零，审计员无权查看正文。
3. 保留见证，单独撤去必需的保全或备份证据。停用立即生效，复职和新增绑定均阻断，补证后重新核权。

## 完成定义

```sh
set -e
mvn -f apps/api-java/pom.xml test
npm run platform:verify
npm run test:architecture
```

**范围外与回退**　不在本卡实现日志检索或整库恢复演练。见证中断时保留拒绝记录和原号，补齐证据再恢复对应范围。
