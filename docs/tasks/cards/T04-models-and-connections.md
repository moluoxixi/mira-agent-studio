# T04 · 维护连接修订和待验模型目录

管理员能完成连接轮换与模型草稿校验，并清楚看见哪些绑定仍在使用旧修订。

| 交付范围 | Java · Web |
| --- | --- |
| 前置业务依赖 | `T01` |
| 准入条件 | 依赖未齐只做隔离样例 |

**必读**　[交付规则](../README.md#rules) · [09-模型与连接](../../设计/技术设计/09-模型与连接/README.md) · [企业接入数据库设计](../../设计/评审稿/企业接入数据库设计.md#model-data) · [11-团队与平台设置](../../设计/交互设计/11-团队与平台设置/README.md) · [工程规范](../../../AGENTS.md)

## 代码落点与分工

- Java 的 [Connections](../../../apps/api-java/src/main/java/io/mira/platform/model/Connections.java) 按租户登记目标引用、轮换和授权，[ModelService](../../../apps/api-java/src/main/java/io/mira/platform/model/ModelService.java) 保存草稿、离线检查并查询影响。Hono 对照[连接](../../../apps/api-hono/src/modules/model/connections.ts)与[模型](../../../apps/api-hono/src/modules/model/models.ts)。
- [连接页](../../../apps/web/src/modules/settings/connections/pages/platform/index.vue)与[模型页](../../../apps/web/src/modules/settings/models/pages/platform/index.vue)分别维护修订和绑定。[模型回归](../../../tests/platform/db03-model.test.mjs)核离线零调用及影响范围，[权限回归](../../../tests/platform/db03-enterprise-model.test.mjs)核跨租户拒绝与凭据轮换。

本地从安装配置读取目标和密钥环境变量，真实凭据保管通道另验。空间基础表随 [access](../../../spec/control/domains/access/001.sql) 安装，默认模型约束随 [model](../../../spec/control/domains/model/001.sql) 追加。

## 存储、接口与约束

- `023/024/025` 分开连接身份、不可变修订和授权，`046` 保存模型修订，仅在 T02 的 `068` 已就绪后衔接模型设置修订，默认值由 T21 决定，`077` 记决定。密钥经专用通道进入保管方，普通编辑只见受限引用状态。
- [BusinessModules](../../../apps/api-java/src/main/java/io/mira/platform/http/BusinessModules.java) 按能力注册 `/api/v1/connections/` 的登记、修订、轮换、授权、停用及 `/api/v1/models/` 的列表、草稿、配置检查和影响预览。新写入需原号和预期修订。静态通过只得到待验配置。
- 区分模型管理、凭据维护、实际使用。联验时企业默认仅在未选择时提示，不改变现有 Agent、任务与计费归属。

## 必测正反例

关联验收　[BA15–16](../01-identity-and-space.md#ba15) · [EA16](../01-identity-and-space.md#ea16) · [DA03](../../设计/评审稿/数据库验收场景.md#da03)

1. 新增模型后轮换连接，旧引用仍指原修订，新修订未试连不能发布。模型设置与空间模式并发更新不互相覆盖。
2. 仅模型管理员改密钥、错租户授权、非法端点或过期修订均拒绝。检查所有离线操作的供应商调用数为零。
3. 先装 T04 时可独立保存草稿。按 [T02](T02-business-spaces-and-sp1.md) 合入 `068` 与 `046` 的关联迁移，两种安装顺序重开后约束一致，未发布模型不能设为默认。

## 完成定义

```sh
set -e
mvn -f apps/api-java/pom.xml test
npm run platform:verify
npm run typecheck -w @mira/web && npm run test:web && npm run build -w @mira/web
npm run test:architecture
```

**范围外与回退**　真实试连与发布见 T21。失败保留旧可用修订和影响清单，不自动替换连接或模型。
