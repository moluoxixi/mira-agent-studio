# T51 · 隔离安装维护、租户读写和成员同步

重开安装和补送空间事件都能工作，普通查询无法切成安装权限。

| 本轮状态 | 本地已实现 |
|---|---|
| 牵头 | 身份与安装 |
| 直接前置 | `T50`、`T20` |
| 关联验收 | [AI02](../05-ai-creation-and-data-access.md#ai02) |

**必读**　[工程规范](../../../AGENTS.md) · [交付规则](../README.md#rules) · [对象化数据访问](../../../.agents/rules/data-access.md) · [迁移核对](../../设计/评审稿/双后端一致性与防漂移.md#object-rollout)

## 代码落点与分工

[Java 迁移](../../../apps/api-java/src/main/java/io/mira/platform/core/Migrations.java)和 [Hono 迁移](../../../apps/api-hono/src/modules/core/migrations.ts)区分安装与租户范围。[Java 身份](../../../apps/api-java/src/main/java/io/mira/platform/access/Access.java)、[Hono 身份](../../../apps/api-hono/src/modules/access/access.ts)与两端目录投递按安装、权限、SP-1 顺序迁移，每域独立签收。

## 存储、接口与红线

对应 [core](../../../spec/control/domains/core/)、[access](../../../spec/control/domains/access/)、[sp1](../../../spec/control/domains/sp1/) 的 7、68、21 个旧定义。安装查询仅接收已核安装身份。成员命令固定租户、空间、主体、来源修订和事件号。撤权水位与回执同事务。禁止空租户代表全体或坏配置回落到健康模式。

## 必测正反例

1. 空库安装后重开，重复相同成员事件只产生一个状态。手动和推送模式分别复核成员列表与退出结果。
2. 两家企业使用相同人员号，交叉查询和复用游标不得读到对方。旧代次重放不得恢复权限。错误的历史迁移摘要必须停机。

## 完成定义

**本地核对**　原 96 项中 93 项保留相同执行计划，3 项无调用者已删除。安装、会话定位、恢复和业务租户查询分别核对。见[安装与入口范围](../evidence/db03/README.md#scope)和[同安装恢复](../../../tests/platform/db03-independent.test.mjs)。

逐项交 96 条归属、安装级例外、两端重开和撤权水位。沿[空库](../../../tests/platform/db03-core.test.mjs)、[空间](../../../tests/platform/db03-spaces.test.mjs)、[身份](../../../tests/platform/db03-identity.test.mjs)补同种子比较。

```sh
set -e
npm run test:architecture
node tools/database/db03-manifest.mjs
mvn -f apps/api-java/pom.xml test
npm run typecheck -w @mira/api-hono && npm run test:hono && npm run build -w @mira/api-hono
npm run platform:verify
npm run authorization:verify
```

**范围外与回退**　不改企业身份源、空间模式或已发布迁移。发生差异时暂停该域写入，保留已提交的事件号和拒绝水位。
