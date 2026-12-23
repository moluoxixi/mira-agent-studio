# 受信节点、外挂目录与会话重建

**节点目标。** [新恢复契约](../../docs/设计/沙箱生命周期与会话恢复.md#native)要求获准文件与原生会话一同核验。阿里云动态挂载 AgenticFS，Fast 用受信侧持久副本。下面的本机目录演练只作基线，按[新用例](../../task/sandbox-acceptance.md#recovery)重新验收。

**v1 过渡协议记录 · 仅供版本追溯。** 本文的团队、邀请、应用角色及本地业务审批对应当时实现或旧方案，不是新装要求。现行目标见[企业接入](../../docs/设计/企业接入与管理菜单.md)、[接入契约](../../docs/设计/统一权限系统与接入契约.md)和[专项验收](../../task/enterprise-acceptance.md)。

[会话与任务](conversations.md) · [任务调度与终态](runtime-jobs.md) · [实际操作与排障](reference-node.md) · [协议测试](../../tests/platform/workspace.test.mjs)

当前提供本机、单团队、单槽、无外部业务写入的隔离演练。参考节点在临时执行目录和独立持久目录之间核对加密副本，演示实例目录删除后重建。演练保留提问和轮次摘要，`history_kind=none`。未保存模型原生会话、进程内存、审批授权、上游密钥、知识正文或历史回答。阿里云及 OpenSandbox 的实际分配和挂载、Codex 或 DSH 的原生会话注入都需要独立验证。

## 节点身份

控制端的 `MIRA_RUNTIME_CONFIG` 指向受信配置文件的绝对路径。未配置时不开放节点接口。部署者给节点单独的凭据，不能使用成员凭据、内容密钥或上游连接凭据。`suiteIds` 只列本团队可演练的套件，最多 64 个，不可重复。`leaseMs` 允许 1,000 至 300,000 毫秒。下面使用合成标识，实际套件还要通过[环境准入](environments.md)。

```json
{
  "version": 1,
  "mode": "rehearsal",
  "tenant": "north",
  "team": "sales",
  "nodeId": "isolated",
  "tokenEnv": "NODE_GRANT",
  "leaseMs": 120000,
  "suiteIds": ["opensandbox-codex"]
}
```

节点持独立 Bearer 访问 `POST /api/v1/runtime/{操作}`。控制端按当前审批、原发起人现权、绑定版本和原票核实每一步。多 Agent 任务保留在队列，不跳过协作方。失去执行权后只允许原票安全清理及核对状态。

## 领取到结案

| 操作 | JSON 字段 | 可验证结果 |
| --- | --- | --- |
| claim | requestId | 无可分配任务返回 `{state:"idle"}`。分配后返回 state、ticket、binding、mount。同一领取号找回原票及当前状态，不再创建实例 |
| mount | ticket、mount、resourceId、mountProof | 原样回传挂载计划。校验副本后，节点提交独立资源号及证明。成功才进入 running |
| context | ticket | 返回 sessionId、round、question、useKnowledge、items、historyHash。只发起一次获准检索。未决请求不能重新外发 |
| freeze | ticket | 进入 finalizing，先登记收尾意图，禁止开始新的执行动作 |
| save | ticket、digest、sizeBytes、historyHash、saveProof | 保存不可覆盖的候选快照，返回当前状态和 checkpointVersion。收尾完成前，新版本不得用于下一次执行 |
| release | ticket、stopProof、detachProof、terminateProof、cleanupProof | 节点已停止写入、卸载、终止并清理临时目录。控制端再次核对授权与检索事实，再发布可用检查点和结果。失权时只收尾 |
| abort | 与 release 相同 | 按原票终止失败的演练，不交付答案。资源归属或释放情况不明时保留现场待核 |
| status | ticket | 返回当前状态及 checkpointVersion，未保存为 0。网络中断先查原操作 |

`ticket` 含 jobId、attempt、runId、instanceId、leaseId、instanceLeaseId、jobEpoch、instanceEpoch。两份租约、两份代次、尝试和运行都必须匹配。任何一个过期都不允许继续取得内容或提交新版本。

`mount` 含 workspaceId、mountId、copyId、candidateId、writerEpoch、baseVersion、baseDigest、historyHash、requestHash。只有初次 `baseVersion=0` 才允许副本号、基版摘要、历史摘要为空。已有版本时必须按指定 copyId 校验基版，禁止换同名目录或空白启动。candidateId 只用于本次候选副本。

## 怎样核对恢复

1. 节点读取控制端指定的加密副本，在新的独立目录内核对密文摘要、工作区、环境与历史链。已确认的审批和当前知识权限以控制端记录为准。
2. 本轮历史摘要按 `history-v1`、上轮历史摘要、会话号、十进制轮次、问题原文的顺序，以单个 LF 分隔，按 UTF-8 编码计算 SHA-256。副本 digest 取整个密文文件的 SHA-256。摘要均为 64 位小写十六进制。
3. 各阶段证明的字段顺序见[参考节点](../../tests/platform/reference-node.mjs)的 `proof` 和[共同样本](../../tests/platform/runtime-fixture.mjs)。这些摘要能检查本地步骤关联。它们不能证明第三方云资源已终止或远端磁盘已卸载。
4. 释放时将回收、任务结束、事件、检查点和通知意图一并提交。失败后只按原票核对。若目录、密钥、映射或版本不符，停止恢复，保留最后已确认的副本。
