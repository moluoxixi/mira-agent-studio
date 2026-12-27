# T20 · 从手动空间切到 SP-1 并核对漏送

管理员预览企业快照对成员和授权的影响，确认后只有一个来源能变更成员。

| 交付范围 | Java · Web |
| --- | --- |
| 前置业务依赖 | `T02` |
| 准入条件 | 依赖未齐只做隔离样例 |

**必读**　[交付规则](../README.md#rules) · [业务空间与成员消息](../../docs/设计/业务空间与成员消息.md#events) · [企业接入数据库设计](../../docs/设计/评审稿/企业接入数据库设计.md#space) · [分阶段实施清单](../../docs/设计/评审稿/分阶段实施清单.md#profiles) · [11-团队与平台设置](../../docs/设计/交互设计/11-团队与平台设置/README.md) · [工程规范](../../AGENTS.md)

## 代码落点与分工

- Java 的 [Db03Directory](../../apps/api-java/src/main/java/io/mira/platform/Db03Directory.java) 分开收件、验证完整性与应用，[Db03Switch](../../apps/api-java/src/main/java/io/mira/platform/Db03Switch.java) 负责预览、撤销和独立复核。Hono 对照[目录收件](../../apps/api-hono/src/modules/access/directory.ts)与[来源切换](../../apps/api-hono/src/modules/access/switch.ts)。
- [企业接入页](../../apps/web/src/modules/settings/team/pages/integration/index.vue)展示差异、有效期和补发号，[业务空间页](../../apps/web/src/modules/settings/team/pages/platform/index.vue)限制手工变更。[SP-1 回归](../../tests/platform/db03-spaces.test.mjs)核分片乱序、双向切换、取消与缺口修复。

本地用签名目录样本投递，实际企业来源和补发链路待现场核验。

## 存储、接口与约束

- `/api/v1/directory/events` 按受信来源、事件号、模式代次与摘要落 `066 m_inbox_record` 或等价收件记录。分开记录收到与生效位置。先应用撤权水位，序列缺口、已过有效期或同号异文时阻断受影响范围。
- `/api/v1/spaces/mode/preview` 在 `014` 固定候选映射和完整快照，返回差异、未匹配者、受影响负责人和短期确认依据。`commit` 复核 `068` 修订、摘要和最后序号，原子切换 `198/199/077` 与待通知。`space_mode` 为 `manual` 或 `push`，角色始终由 Mira 管理。
- 推送模式只读空间名称及成员增删，界面提示企业侧调整方式，保留有效期、缺口和可复制的脱敏补发号。

## 必测正反例

关联验收　[EA49–62](../01-identity-and-space.md#ea49) · [DA01](../../docs/设计/评审稿/数据库验收场景.md#da01)

1. 双向预览与取消不改现权，确认后旧来源晚到不生效。重送相同事件只应用一次，推送期间仍能维护本地角色。
2. 丢失末条、乱序、过期预览、同名误匹配、应用中断或 I5 先到均不得复权。手工增员 `403`，修订冲突 `409`。

## 完成定义

```sh
set -e
mvn -f apps/api-java/pom.xml test
npm run platform:verify
npm run typecheck -w @mira/web && npm run test:web && npm run build -w @mira/web
npm run test:architecture
```

**范围外与回退**　不靠后台轮询补齐。失败维持旧有效代次或冻结，核齐后重做预览，不自动退回手动。
