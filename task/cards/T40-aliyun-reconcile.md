# T40 · 阿里云创建丢响应后只读核对原申请

即使第一次创建已经成功而调用端没有收到响应，核对原申请也不会重复创建或唤醒实例。

| 交付范围 | 执行包 · 模拟 |
| --- | --- |
| 前置业务依赖 | 无 |
| 准入条件 | 仅限回环或进程内替身。无公网、无云密钥、无正式环境证明。 |

**必读**　[交付规则](../README.md#rules) · [沙箱生命周期与会话恢复](../../docs/设计/沙箱生命周期与会话恢复.md#hub-reference) · [沙箱生命周期与会话恢复](../../docs/设计/沙箱生命周期与会话恢复.md#aliyun) · [全平台数据库设计](../../docs/设计/评审稿/全平台数据库设计.md#sandbox-data) · [工程规范](../../AGENTS.md)

## 代码落点与分工

- 沿用[参考项目](../../docs/设计/沙箱生命周期与会话恢复.md#hub-reference)分开查询、连接和销毁的做法，拒绝首条命中即接管和连接后自动续时。[回环适配器](../../packages/runner/src/aliyun.ts)查完分页再复核唯一详情。[节点](../../apps/executor/src/transport/aliyun-runtime.ts)在复用前另行登记连接意图。
- [适配器用例](../../packages/runner/src/aliyun.test.ts)验证只创建一次，重启后只读核对。[回环用例](../../tests/platform/aliyun-sandbox.test.mjs)验证到期变更、连接与删除回执丢失。[节点接管用例](../../tests/platform/aliyun-custody.test.mjs)核对原申请和清理次数。生产包不得反向导入[模拟器](../../platform/tools/aliyun-sandbox/mock.mjs)。

## 存储、接口与约束

- 按锁定的[极速版兼容范围](https://help.aliyun.com/zh/agent-sandbox/e2b-compatibility-explanation)固定请求与响应样本。`POST /v2/sandboxes` 只接收受信模板、非密申请标记、受限出网、有限超时，超时动作明确选用 `kill`。对照[本地 SDK 记录](../../docs/设计/方案多维度审核报告.md#sandbox-baseline)，`timeoutMs=60000` 应落为 HTTP `timeout=60`、`autoPause=false`，自动恢复关闭。秒与 SDK 毫秒仅在适配器内换算。去除创建和投递的隐式重试。
- 用合成记录表示 T36 的 `102/105/106/134` 申请、观察、释放和容量事实。创建时发送 `network.allowPublicTraffic=false`。[单实例实测](../../docs/设计/沙箱生命周期与会话恢复.md#aliyun-probe)发现列表可能延迟并省略策略字段。`GET /v2/sandboxes` 按原范围和标记查到末页，命中唯一实例后用 `GET /sandboxes/{id}` 核模板、身份、时限、关闭出网和匿名访问、到期销毁与禁止自动恢复。只读核对与取得执行通道是两个动作。
- 发现唯一且证据完整时只返回可补记的物理号。零条、分页上限、令牌循环、多条、错域、超时及 5xx 保持待核。明确未分配才能退额。释放只对已授权资源调用 `DELETE /sandboxes/{id}`，失联只读查原号。
- 核对结束后，接受独立的获准连接意图。`connect` 可能重设到期且沿用访问票。按已批准的剩余时限申请，复查身份、运行态和 `endAt`。超时只读核对，禁止隐式 `setTimeout`。访问票只留在受信适配器。

## 必测正反例

关联验收　[SA05](../04-sandbox-and-recovery.md#sa05) · [SA41](../04-sandbox-and-recovery.md#sa41) · [DA09](../../docs/设计/评审稿/数据库验收场景.md#da09)

1. 注入创建已落地但响应丢失，重启后只读找回，全程创建恰好 1 次。首次命中、后页又有一条时不得接管。中途分页失败不作查空。列表与详情的到期时间相差一秒，即使均未超限也保持待核。下一轮只读核对一致后才可补记。
2. 核对阶段统计 `connect/setTimeout/pause/kill` 均为零。伪造旧申请、错账号、模板不符、详情缺字段、删除响应丢失时不猜测归属。用受信模拟器记录方法、资源关联号和次数，日志不含密钥与访问令牌。
3. 另测合法连接、越界改期、连接已生效但响应丢失。每笔意图最多一次连接，未核清期限或未获受限通道时文件、命令调用均为零。T42 再验旧通道失效。

## 完成定义

```sh
set -e
node --test packages/runner/src/aliyun.test.ts tests/platform/aliyun-sandbox.test.mjs
npm run test:runner && npm run test:executor
npm run test:architecture
```

交付请求顺序及次数断言。旧命名卷用例仅是基线，新增用例须直接覆盖本卡适配器。

**范围外与回退**　不移除 `trial.mjs` 的回环保护，不复制其查找后自动连接行为。失败保留原号和待核状态。
