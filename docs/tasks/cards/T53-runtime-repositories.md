# T53 · 迁移任务、租约和协作的原子读写

任务中断后只由新持有者接管，子运行、工作区和外发回执不重复。

| 本轮状态 | 本地已实现 |
|---|---|
| 牵头 | 执行与协作 |
| 直接前置 | `T50`、`T46`、`T13`、`T29` |
| 关联验收 | [AI04](../05-ai-creation-and-data-access.md#ai04) |

**必读**　[工程规范](../../../AGENTS.md) · [交付规则](../README.md#rules) · [对象化数据访问](../../../.agents/rules/data-access.md) · [迁移核对](../../设计/评审稿/双后端一致性与防漂移.md#object-rollout)

## 代码落点与分工

[Java 任务](../../../apps/api-java/src/main/java/io/mira/platform/jobs/Jobs.java)、[租约](../../../apps/api-java/src/main/java/io/mira/platform/runtime/RuntimeLease.java)、[子任务](../../../apps/api-java/src/main/java/io/mira/platform/collaboration/ChildRuns.java)与 [A2A](../../../apps/api-java/src/main/java/io/mira/platform/a2a/A2a.java)分别对应 Hono 的 [jobs](../../../apps/api-hono/src/modules/jobs/)、[runtime](../../../apps/api-hono/src/modules/runtime/)、[collaboration](../../../apps/api-hono/src/modules/collaboration/)、[a2a](../../../apps/api-hono/src/modules/a2a/)。按任务事件、租约与工作区、协作和外部事件逐批迁移。

## 存储、接口与红线

覆盖 jobs 50、runtime 92、collaboration 16、a2a 11。命令内固定任务、持有者、双租约和当前代次。保存版本、受理事件与回执按原事务边界提交。外部请求不进事务，恢复不改原绑定。

## 必测正反例

1. 同一事件断线后重连。先保存再停节点，双租约过期后新节点接管，核验一个有效工作区头、连续事件和唯一外发记录。
2. 过时代次、错误主体、同号异文和父子间扩大范围的写入全部失败。丢响应不得触发新申请，旧节点影响行数为零。

## 完成定义

**本地核对**　原 169 项中 165 项等计划，2 项收窄读取，2 项删除，另增 2 项。协作追溯使用委派号与子运行号。见[查询差异](../evidence/db03/README.md#changes)。[协作重启](../../../tests/platform/db03-collab.test.mjs)与[受信恢复](../../../tests/platform/db03-independent.test.mjs)按原号核对任务和在途结果。[环境演练](../../../tests/platform/db03-runtime.test.mjs)查不到原号时队列数量不变。[名片绑定](../../../tests/platform/db03-a2a.test.mjs)查单不重读远端，原授权撤回后拒绝展示。

按[任务](../../../tests/platform/db03-jobs.test.mjs)、[运行](../../../tests/platform/db03-runtime.test.mjs)、[协作](../../../tests/platform/db03-collab.test.mjs)和 [A2A](../../../tests/platform/db03-a2a.test.mjs)交 169 项比较，逐次列事件、版本与旧写拒绝。

```sh
set -e
npm run test:architecture
node tools/database/db03-manifest.mjs
mvn -f apps/api-java/pom.xml test
npm run typecheck -w @mira/api-hono && npm run test:hono && npm run build -w @mira/api-hono
npm run test:runner && npm run test:executor && npm run test:integration
npm run platform:verify
npm run authorization:verify
```

**范围外与回退**　不变更云接入和现场范围。冻结新领取，按原号核对已发与未决请求，恢复前不得刷新旧代次。
