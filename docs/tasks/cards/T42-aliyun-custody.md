# T42 · 用可控时钟验证短留、追问与到期竞争

交还算力后，只有已成功结案的同一会话可以在限时内重新认领，旧进程和过期清理不能影响新执行。

| 交付范围 | Java · 节点 · 执行包 · Web |
| --- | --- |
| 前置业务依赖 | `T41`、`T37` |
| 准入条件 | 仅限回环或进程内替身。无公网、无云密钥、无正式环境证明。 |

**必读**　[交付规则](../README.md#rules) · [沙箱生命周期与会话恢复](../../设计/沙箱生命周期与会话恢复.md#identity) · [沙箱生命周期与会话恢复](../../设计/沙箱生命周期与会话恢复.md#aliyun) · [全平台数据库设计](../../设计/评审稿/全平台数据库设计.md#sandbox-data) · [18-用量与预算](../../设计/技术设计/18-用量与预算/README.md) · [工程规范](../../../AGENTS.md)

## 代码落点与分工

- 沿用[参考项目](../../设计/沙箱生命周期与会话恢复.md#hub-reference)扫描后复核持有人的做法，到期清理无需等待 `PAUSED`。[Java 租约](../../../apps/api-java/src/main/java/io/mira/platform/runtime/RuntimeLease.java)和 [Hono 租约](../../../apps/api-hono/src/modules/runtime/leases.ts)用[运行域的条件更新](../../../spec/control/domains/runtime/queries.json)保证认领和销毁只能成功一方。[Java 工作区](../../../apps/api-java/src/main/java/io/mira/platform/runtime/RuntimeWorkspace.java)与 [Hono 工作区](../../../apps/api-hono/src/modules/runtime/workspace.ts)核对交还条件和最早截止时间。
- [独立节点](../../../apps/executor/src/transport/db03-runtime.ts)通过[回环适配器](../../../apps/executor/src/transport/aliyun-runtime.ts)核旧通道失效、再次连接和终止回执。[工作台](../../../apps/web/src/modules/settings/environments/pages/platform/index.vue)显示原申请、持有代次和最晚释放时间。
- [可控时钟](../../../apps/api-java/src/test/java/io/mira/platform/runtime/RuntimeTest.java)核截止边界。[双端短留用例](../../../tests/platform/aliyun-custody.test.mjs)核竞争、接管和删除次数。仅限本机合成任务，云端状态、旧票直连阻断和费用按[沙箱验收矩阵](../04-sandbox-and-recovery.md#sa)的 SA24–30、SA39、SA51 另验。

## 存储、接口与约束

- `timeoutSeconds` 必填，无深休眠。`saveReserveSeconds` 大于零且小于可用窗口。`idleDestroySeconds=0` 关闭短留。保管截止取停写交还加窗口、实际到期、授权及预算的最早值，历史、探活不续时。无信号只显示“已保留，云端状态未确认”。
- 仅入口交互成功、子运行和发件均已核清、完整提交且可证清场才允许交还。按 [DB03 交接](../../设计/评审稿/全平台数据库设计.md#sandbox-data)核版本头和清场证明，封 `097/103` 为 `detached`，关 `104/112`，`102` 换代归会话保管，记 `105` 并保留物理占用。交还不写 `106`，不得伪造卸载证明。等待、撤权、失败、试跑、岗位、定时和子运行一律走真实释放。
- 按资源修订、持有人与 `owner_epoch` 原子争取认领或销毁权。原任务成功后才可再领，新问题使用全新任务、运行、实例和双租约，`resource_key + acquired_epoch` 历史唯一。销毁先改为清理中并记 `106`，从此禁止认领。迟到清理不得再次触云。
- 认领后核 T40 的连接意图、实际期限和 T41 的挂载。即使连接返回同一访问票，旧通道也不得读写或下令。无法阻断直连则关闭短留。

## 必测正反例

关联验收　[SA24–30](../04-sandbox-and-recovery.md#sa24) · [SA39](../04-sandbox-and-recovery.md#sa39) · [SA51](../04-sandbox-and-recovery.md#sa51) · [DA09](../../设计/评审稿/数据库验收场景.md#da09)

1. 10:04 交还、窗口 300 秒，10:09 禁止认领。另测云端 10:06 到期、授权更早、0 窗口、提交回包丢失。短留命中仅复用物理资源，不沿用旧授权。
2. 同步放行追问、销毁和撤权。两条互斥路径只赢一方，撤权时拒新执行。模拟终止响应丢失、云端仍为 RUNNING、旧进程未静止及保存余量不足，检查不重复清理、不误退额度。
3. 阻断测试节点调用旧 Docker 控制器，用独立节点接 Java 和回环适配器。交还后断电，按原号补结案，旧通道请求成功数和供应商删除调用数均为 0。再领后核连接前后期限，最终主动销毁仅一笔 `106`、一次删除。

## 完成定义

```sh
set -e
mvn -f apps/api-java/pom.xml test
npm run platform:verify
node --test apps/executor/src/runner/aliyun.test.ts tests/platform/aliyun-sandbox.test.mjs tests/platform/aliyun-custody.test.mjs
npm run test:runner && npm run test:executor
npm run typecheck -w @mira/web && npm run test:web && npm run build -w @mira/web
npm run test:architecture
```

**范围外与回退**　不创建主动暂停表，不以短留代替文件恢复。关闭短留后排空保管，收尾按原代次核账。
