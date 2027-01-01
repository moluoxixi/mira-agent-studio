# T38 · 按原生号恢复 Codex 与 DSH 并核实有效上下文

两种 Harness 各自在全新私有 Home 恢复一次已确认回合，首条追问不重复历史或工具动作。

| 交付范围 | Java · 执行包 · 节点 |
| --- | --- |
| 前置业务依赖 | `T37`、`T21` |
| 准入条件 | 先交付受控协议样本，真实引擎在 T17 或 T19 按各自组合补验。 |

**必读**　[交付规则](../README.md#rules) · [沙箱生命周期与会话恢复](../../设计/沙箱生命周期与会话恢复.md#native) · [11-运行环境](../../设计/技术设计/11-运行环境/README.md) · [21-跨模块调用链](../../设计/技术设计/21-跨模块调用链/README.md) · [工程规范](../../../AGENTS.md)

## 代码落点与分工

- [独立节点](../../../apps/executor/src/transport/db03-runtime.ts)通过[演练进程](../../../apps/executor/src/runner/rehearsal.ts)核线程与末位，按[帧协议](../../../apps/executor/src/runner/runtime-protocol.ts)和[回执校验](../../../apps/executor/src/runner/worker-wire.ts)处理当轮输入输出。[Java](../../../apps/api-java/src/main/java/io/mira/platform/runtime/RuntimeTurns.java)与 [Hono](../../../apps/api-hono/src/modules/runtime/turns.ts)复核历史授权和输入摘要。[双端恢复回归](../../../tests/platform/harness-resume.test.mjs)核换节点后的输入与答案。
- [原生恢复程序](../../../apps/executor/sandbox/native.py)在新 Home 中重建获准日志。[隔离容器用例](../../../tests/isolation/harness-resume.integration.ts)分别核 Codex、DSH 的原生号、末位和模型替身实际收到的历史。

DB03 协议演练与隔离容器的原生恢复分别取证。真实套件和模型入口按[沙箱验收矩阵](../04-sandbox-and-recovery.md#sa)的 SA31–36 逐组合复验。

## 存储、接口与约束

- 按锁定版本登记启动清单。当前 `worker.py` 的 `/dev/shm/mira` 只适用于旧隔离档，新套件须验证 `/mnt/mira` 目录布局。核 `ready/turn/generate/result/request/done` 与版本 1、帧长小于 1 MiB，取消、超时及退出均有回执。`113/116/125` 关联已核文件集、线程、末位和当轮增量，不复制整个 Home。
- Codex 使用 `/data/mira/codex`，首轮 `ephemeral=false`，只按原 `threadId` 执行 `thread/resume`。DSH 取消固定会话号 `mira`，使用 `/data/mira/dsh`，核文件格式、压缩代次和末位后按原生 ID 调 `resume_session`。原生材料、网关实际输入和最终交付分开核权。
- `generate` 关联运行、轮次、原生末位和获准增量。控制面复核双租约、来源、模型与预算，按原调用号发件。核 `result`、`done` 与用量后按权交付，旧演练答案限隔离档。节点回执日志只存序号和受保护的摘要。
- 先在隔离环境验证引擎本身，厂商接入后逐组合复验。失败要保留缺口并阻止继续发件，不能静默新建空线程。

## 必测正反例

关联验收　[SA31–36](../04-sandbox-and-recovery.md#sa31) · [DA10](../../设计/评审稿/数据库验收场景.md#da10)

1. 旧聊天值 8、新获准私稿值 6，加入不同合成标记。新 Home 恢复后首个增量只出现一次，隔离档在模型替身入口核每条获准历史各一次，按原任务从 Java 重读同一答案。仅核末条输入摘要、返回固定演练答案或首条检索原文均失败。实机另核真实模型入口和最终答案，不能只看 UI。
2. 错号、临时线程、日志未落稳、末位不符、权限变窄、残留锁文件与旧凭据均不得直接续跑。恢复阶段新建线程、模型请求和业务写入均为零。模型发件丢响应只查原号。

## 完成定义

```sh
set -e
mvn -f apps/api-java/pom.xml test
npm run platform:verify
node --test tests/platform/harness-resume.test.mjs
npm run test:list -- isolated
npm run test:runner && npm run test:executor
npm run test:integration
npm run test:architecture
```

核新用例列入隔离套件，具备隔离运行环境时另跑 `npm run test:isolated`。缺真引擎只能标协议已验，分别列出未验组合。

**范围外与回退**　不声称单机结果证明云端恢复。停用不兼容引擎，原始版本保留，另开新线程须按授权重建流程。
