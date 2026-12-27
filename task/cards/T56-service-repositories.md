# T56 · 清理独立服务与保留业务模块的无用读写

控制面停机时网关和门户能独立办单，仅给实际使用的存储与备份路径交付对象化访问。

| 本轮状态 | 本地已实现 |
|---|---|
| 牵头 | 独立服务与存储 |
| 直接前置 | `T50`、`T09`、`T23`、`T74`、`T75` |
| 关联验收 | [AI07](../05-ai-creation-and-data-access.md#ai07) |

**必读**　[工程规范](../../AGENTS.md) · [交付规则](../README.md#rules) · [对象化数据访问](../../.agents/rules/data-access.md) · [迁移核对](../../docs/设计/评审稿/双后端一致性与防漂移.md#object-rollout)

## 代码落点与分工

分别从[身份存储](../../services/identity/src/store.ts)、[门户](../../services/portal/src/)、[网关账本](../../services/gateway/src/journal.ts)和[共享服务](../../services/shared/src/)追查驱动调用。另核[保留业务模块](../../apps/api/src/modules/)与[存储及备份](../../apps/api/src/infrastructure/storage/)，逐服务建立仓储和直接语句清单。

## 存储、接口与红线

先按入口、调用方、测试和用途列出存储操作。仅为废弃 HTTP、旧样例或无使用方兼容而存在的路径直接移除，联动清掉导出、装配、依赖和无效夹具。仍承担领域、协议和备份职责的操作才对象化。服务各自拥有事务和安装键，禁止跨库代办、重开旧 HTTP 或改写历史标识。

## 必测正反例

1. 关停 Mira 仍能由外部应用按原许可读取。门户、身份与 G 分别重开，核对原回执。备份在新目录恢复后，同一版本的关键业务事实一致。
2. 门户不能越权读网关库。一个服务的管理身份不能代替另一个服务的授权。同版快照恢复不得复活已撤范围，未登记内联语句应被架构检查拦截。

## 完成定义

**本地核对**　已移除无调用方的旧读写，保留各服务的独立安装、事务和恢复边界。[仓储清单](../../platform/tools/service-repositories.mjs)用 `node platform/tools/service-repositories.mjs --inventory` 复查，[调用方测试](../../tests/architecture/service-repositories.test.ts)排除同名字段误报。[身份管理页](../../tests/authorization/identity.test.mjs)按账号游标每页显示至多 20 人，分开查询本页人员、角色和可恢复应用。关闭最后一份应用授权后不显示空选择框，恢复时重新核对账号与应用。上、下翻页入口和退出后再访问均有断言。复查到类方法后，7 个查询各自唯一的上游入口均已退出，连同对应定义移除。基线留下 737 处 prepare 和 13 处 exec，归入 748 个方法，加上接入流程新增的 16 个，共 764 个方法、812 处类型化引用。[本轮验收](../本轮本地验收.md#cases)单列 DB03 和独立服务。后者的逐项对照与 SQLite 执行计划在 `~/workspace/Mira-验收/本地服务仓储-20261228/`。

逐服务列文件、操作、调用者与处置，不混入 666 个定义。用[网关](../../tests/authorization/gateway.test.mjs)、[身份](../../tests/authorization/identity.test.mjs)、[门户](../../tests/authorization/portal.test.mjs)、[恢复](../../tests/authorization/recovery.test.mjs)核订单与独立性。

```sh
set -e
npm run test:architecture
node platform/tools/db03-manifest.mjs
mvn -f apps/api-java/pom.xml test
npm run typecheck -w @mira/api-hono && npm run test:hono && npm run build -w @mira/api-hono
npm run test:api && npm run test:integration
npm run platform:verify
npm run authorization:verify
```

**范围外与回退**　不合库、不升级业务令牌策略。异常按服务隔离并修复，保留各自未决请求并按原号复核。
