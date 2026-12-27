# T02 · 手动维护平级业务空间与负责人

管理员能在手动模式创建同名但互不继承的业务空间，负责人失权后能按流程补任。

| 交付范围 | Java · Web |
| --- | --- |
| 前置业务依赖 | `T01` |
| 准入条件 | 依赖未齐只做隔离样例 |

**必读**　[交付规则](../README.md#rules) · [业务空间与成员消息](../../docs/设计/业务空间与成员消息.md) · [企业接入数据库设计](../../docs/设计/评审稿/企业接入数据库设计.md#space) · [企业接入与管理菜单](../../docs/设计/企业接入与管理菜单.md) · [11-团队与平台设置](../../docs/设计/交互设计/11-团队与平台设置/README.md) · [工程规范](../../AGENTS.md)

## 代码落点与分工

- Java 的 [Db03Spaces](../../apps/api-java/src/main/java/io/mira/platform/Db03Spaces.java) 处理成员、角色与负责人交接，[Db03Administration](../../apps/api-java/src/main/java/io/mira/platform/Db03Administration.java) 提供候选人。Hono 对照[空间处理器](../../apps/api-hono/src/modules/access/spaces.ts)。
- [业务空间页](../../apps/web/src/modules/settings/team/pages/platform/index.vue)通过[空间客户端](../../apps/web/src/modules/settings/team/client.ts)提交变更。[核心回归](../../tests/platform/db03-core.test.mjs)核同名隔离、重新加入、补任冲突和追加模型后的默认值约束。

## 存储、接口与约束

- `068` 的 `space_mode=manual`、`mode_epoch` 与 `settings_rev` 由接入管理员维护。`198` 以租户和空间号唯一。`199` 主键为租户、空间和成员，`membership_epoch` 是连续资格代次。负责人按活动成员关系唯一，交接锁定空间与修订。
- `068` 先交空间设置。`046` 未就绪时默认模型号和版本均为空，不建悬空引用。T02、T04 后合入的一方追加同租户模型约束，复用同一迁移。
- 在 `/api/v1/spaces/` 下约定列表、创建、成员、角色、补任操作。核验动作、预期修订及稳定命令号，变更同事务写 `077`。同步明确 `026/197` 的资源策略与受众依据。成员归属不产生资源权或企业审批权。
- 失去最后负责人转待认领。补任另核有效成员、利益冲突与企业管理授权，历史记录留原人、原代次。

## 必测正反例

关联验收　[EA19–21](../01-identity-and-space.md#ea19) · [EA49–54](../01-identity-and-space.md#ea49) · [X07](../03-agent-versions-and-sharing.md#x07) · [DA01](../../docs/设计/评审稿/数据库验收场景.md#da01)

1. 一人加入两个空间，退一不影响另一。原空间移出再加入为普通成员，旧授权、审批、私稿和交接任务不能恢复。
2. 并发交接仅一次成功，另一方 `409`。跨企业、普通管理员自任、待认领时违规扩权或推送模式强改成员均被拒。
3. 未安装模型模块时可独立建空间并重开。接入 T04 后原空间模式和修订不变，跨租户或只填一半的默认模型引用均拒绝。

## 完成定义

```sh
set -e
mvn -f apps/api-java/pom.xml test
npm run platform:verify
npm run typecheck -w @mira/web && npm run test:web && npm run build -w @mira/web
npm run test:architecture
```

**范围外与回退**　不引入组织树、邀请码或自动拉取。切换来源见 T20，异常保留原空间号、冻结受影响的增权。
