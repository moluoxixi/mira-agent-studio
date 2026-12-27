# T36 · 控制面领单，节点断电也能按原申请收尾

从 Java 领取一项合成任务，经独立节点执行后只结案一次，丢失响应可在另一节点核清原申请。

| 交付范围 | Java · 节点 · 执行包 |
| --- | --- |
| 前置业务依赖 | `T35`、`T31` |
| 准入条件 | 依赖未齐只做隔离样例 |

**必读**　[交付规则](../README.md#rules) · [沙箱生命周期与会话恢复](../../docs/设计/沙箱生命周期与会话恢复.md#identity) · [全平台数据库设计](../../docs/设计/评审稿/全平台数据库设计.md#sandbox-data) · [10-对话与任务](../../docs/设计/技术设计/10-对话与任务/README.md) · [11-运行环境](../../docs/设计/技术设计/11-运行环境/README.md) · [分阶段实施清单](../../docs/设计/评审稿/分阶段实施清单.md#early) · [工程规范](../../AGENTS.md)

## 代码落点与分工

- [Java](../../apps/api-java/src/main/java/io/mira/platform/Db03RuntimeLease.java)和 [Hono](../../apps/api-hono/src/modules/runtime/leases.ts)按[DB03 事务语句](../../platform/v1/migrations/db03/runtime/statements.sql)处理领取、双租约续期、原申请核对和清理权接管。接管仅授权核对与收尾。
- [独立节点](../../apps/executor/src/transport/db03-runtime.ts)依[执行契约](../../packages/contracts/src/execution.ts)和[签名校验](../../packages/runner/src/runtime-wire.ts)限制可执行时段。[本机资源记录](../../apps/executor/src/transport/rehearsal-host.ts)与[回执日志](../../apps/executor/src/journal/worker-log.ts)供重启后核对。
- [并发领取与断电回归](../../tests/platform/node-executor.test.mjs)核对唯一终态。[Java 时钟用例](../../apps/api-java/src/test/java/io/mira/platform/Db03RuntimeTest.java)与[执行包时钟用例](../../packages/runner/src/runtime-wire.test.ts)分别验证租约边界。[旧节点协议](../../platform/v1/node.md)及[旧运行回归](../../tests/platform/runtime-jobs.test.mjs)仅供兼容对照。

常规回归用[受控时钟](../../tests/platform/db03-runtime-clock.mjs)推进 1,200 秒。独立执行器每 25 秒经回环 HTTP 续租，45 次后完成保存，模拟回执丢失并终止节点。到期后由另一节点按原申请收尾，核对双租约换代、版本头和单次结算。另在收到部分正文时拒绝续租，验证在途请求立即停止，旧节点不生成第二次也不再写入。

## 存储、接口与约束

- 在执行节点接入 `/api/v1/runtime/` 的 `claim/mount/context/freeze/save/release/abort`，补状态回查、两份租约分别续约及失权接管。由本卡先引入 `085–088/090` 等适用父项的最小已审结构，与 T12 共用。隔离档使用合成工作区与可控回执，复用 `/runs` 的签名、去重及确认机制。声明一种领取来源，绝不让同一任务由两套调度者领取。现有参考节点只作样本。
- `packages/contracts/src/execution.ts`、`worker-wire.ts`、`controller.ts` 与 Java 逐字段核对 T35 的套件、实例、请求原号、两份租约及代次。受信分派只走已核适配器。旧 `worker-service.ts` 的 150 秒和 `NodeProtocol.java` 的 300 秒不能作为新协议的总时限，连接改期和供应商续时不延长任一平台租约。
- `091` 任务租约、`097/099` 运行与收尾、`100` 节点、`102–106` 物理资源、逻辑实例、实例租约、观察与释放意图、`134` 容量须按动作闭合。领取和发件前固化原申请、执行代次、主体、绑定与占用。`165/166` 只留限量序号、摘要和待确认回执，未确认不删。未开预热池时不建 `101`，两条目标路径均不建主动暂停用的 `107/108`。
- 每次写回核当前双租约与代次，过期只能在另获清理权后收尾。按原申请查唯一资源、确未分配或待核三种结果。未决保留名额且禁止二次创建。清场、挂载失效、终止及本地清理分别确认。
- 无池新装按[条件清单](../../docs/设计/评审稿/分阶段实施清单.md#profiles)同时裁去 `102/103` 的两条池外键和四个池索引，两个 `pool_id` 均限为空。验无池创建成功、非空池号拒绝。
- `097` 递归核 `086/087/091/093/096` 的适用父项。计费分配先过 [T31 首次计费检查](T31-budget-settlement.md#before-charge)，缺项只做合成领取。断电重开核原号的容量与费用各保留一次。

## 必测正反例

关联验收　[SA17–18](../04-sandbox-and-recovery.md#sa17) · [SA37–41](../04-sandbox-and-recovery.md#sa37) · [DA09](../../docs/设计/评审稿/数据库验收场景.md#da09)

1. 同一领取请求并发仅一个运行。任一租约过期、回执乱序、结案事务回滚、执行节点断电和备用节点接管，旧代次成功写回为零，核唯一终态与原回执重读。
2. 对原申请注入唯一、多个、空页和截断。仅权威未分配可直接退额。超容量时拒绝或排队，不挤占其他租户。检查节点日志无原文或长期凭据。
3. 关闭 Docker，以独立进程连接 Java 和本机受信替身。用受控时钟走完 1,200 秒任务，越过 150、300 秒两个旧截止。只续其中一份、交换两份代次、替换套件或重放旧签名时，新增发件与可见写回均为零。重启只复用原号和确认过的回执。

## 完成定义

```sh
set -e
mvn -f apps/api-java/pom.xml test
npm run platform:verify
node --test tests/platform/node-executor.test.mjs
npm run test:runner && npm run test:executor
npm run test:integration
npm run test:architecture
```

相同用例还提供真实计时模式，独立运行各约 20 分钟。回环代理延后约 1,128 秒交付生成回执，不改时钟或库内时限。此项能复现时钟快进无法发现的 HTTP 提前断开。生成受任务截止、保存预留和双租约约束，普通操作保留短超时。`WALL-LOCAL` 留下接管节点、实际耗时、续租次数、版本与结算。实例仍为本机替身。`test:integration` 单验旧 Docker 路径。

```sh
set -e
for side in java hono; do
  MIRA_TEST_DB03_BACKEND="$side" MIRA_TEST_DB03_WALL=1 node --test --test-reporter=tap --test-timeout=1300000 --test-name-pattern='T36 · 1200' tests/platform/node-executor.test.mjs
done
```

**范围外与回退**　不接厂商 SDK，不把合成实例当真实套件。退回到停止新领、原号核对模式，保留 WAL 与未决占用。
