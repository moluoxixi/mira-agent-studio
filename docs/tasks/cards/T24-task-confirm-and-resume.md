# T24 · 工作台意图确认与等待后按原号续办

员工在任务中心确认一笔出库，等待企业处理时已释放算力，回来能看到真实结果。

| 交付范围 | Java · G · Web |
| --- | --- |
| 前置业务依赖 | `T09`、`T12` |
| 准入条件 | 依赖未齐只做隔离样例 |

**必读**　[交付规则](../README.md#rules) · [14-审批与回执](../../设计/技术设计/14-审批与回执/README.md) · [08-审批与业务回执](../../设计/交互设计/08-审批与业务回执/README.md) · [MCP统一授权网关](../../设计/MCP统一授权网关.md) · [企业接入数据库设计](../../设计/评审稿/企业接入数据库设计.md#call-kinds) · [沙箱生命周期与会话恢复](../../设计/沙箱生命周期与会话恢复.md) · [工程规范](../../../AGENTS.md)

## 代码落点与分工

- Java 的 [EnterpriseOrders](../../../apps/api-java/src/main/java/io/mira/platform/enterprise/EnterpriseOrders.java) 绑定确认、发件许可和收件事件，[Jobs](../../../apps/api-java/src/main/java/io/mira/platform/jobs/Jobs.java) 区分回执办结与续算。Hono 对照[原单](../../../apps/api-hono/src/modules/enterprise/orders.ts)和[回调](../../../apps/api-hono/src/modules/enterprise/callbacks.ts)。网关经[内部入口](../../../apps/gateway/src/internal.ts)回验并[投递进度](../../../apps/gateway/src/events.ts)。
- [任务操作](../../../apps/web/src/modules/workbench/tasks/components/JobActions/index.vue)进入[业务回执页](../../../apps/web/src/modules/management/business/pages/platform/index.vue)确认和查单。回归核对[页面中断与失权](../../../apps/web/tests/integration/mcp/db03-enterprise.integration.ts)、[原单重试](../../../tests/platform/db03-retry.test.mjs)、[停机期间回执与续办](../../../tests/platform/db03-journey.test.mjs)和[单独撤单](../../../tests/platform/db03-enterprise-cancel.test.mjs)。

本地以回环仓储、采购样本和本机执行进程核对，真实企业审批及跨机算力释放仍需现场证据。

## 存储、接口与约束

- 内部稳定键由租户、安装、任务、逻辑步骤、发生序号组成。`065/066` 或等价机制确保待发与收件可靠。`092–095` 区分等待、本人确认与命令，`094` 只证明意图，`099/115` 证明收尾及等待可见条件。G 原单按 T09 保存。来自 `/api/gateway/events` 的已验证事件按安装、原号和修订去重。发现缺口先查原号，旧事件不能倒退终态。
- `/gateway/v1/invocations` 在真正发件前最终回验并消费单次许可。等待企业、补授权、补件先停写并保存释放。仅补回执沿用原尝试，确需计算才开下一尝试并恢复原绑定。企业结果不因用户关闭页面而改变。
- 任务中心显示待我确认、等待企业、结果待核对与业务回执。沿用工作台业务入口，撤销本地批准、限额和转派企业业务的权限。

## 必测正反例

关联验收　[BA36–38](../01-identity-and-space.md#ba36) · [BA46–49](../01-identity-and-space.md#ba46) · [MC45–46](../02-mcp-gateway-and-reuse.md#mc45) · [G04–07](../03-agent-versions-and-sharing.md#g04) · [DA07](../../设计/评审稿/数据库验收场景.md#da07)

1. 第 4 次确认未办后重试到第 5 次，重复确认仍是 5。丢响应、换节点和补回执后对账一次，只有查单时新建沙箱数为零。
2. 本人改数量、重放旧等待、错主体、审批后撤权、执行失败与已消费许可未发逐一核验。业务已发但无披露权时保留事实且不交付正文。

## 完成定义

```sh
set -e
mvn -f apps/api-java/pom.xml test
npm run platform:verify
npm run authorization:verify
npm run typecheck -w @mira/web && npm run test:web && npm run build -w @mira/web
npm run test:architecture
```

**范围外与回退**　不替企业审批，不把回调当新执行指令。失联时冻结未发步骤，已发事项按原号核对。
