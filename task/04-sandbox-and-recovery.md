# 04　OpenSandbox Fast 跨节点恢复与阿里云沙箱延后项

[返回任务总览](README.md) · 本期沙箱主线以 **OpenSandbox Fast Sandbox（`T17`）** 交付正式隔离运行与跨节点恢复；**阿里云 Agent Sandbox（`T19`）** 已明确延后，不阻塞主线。

| 编号 | 状态 | 独立成品任务卡 | 核心交付结果 | 前置依赖 |
| --- | --- | --- | --- | --- |
| `T17` | 正式 | [T17 · OpenSandbox Fast Sandbox 跨节点恢复与固定目录零 Token 契约](cards/T17-opensandbox-fast-and-recovery.md) | E3(Codex)/E4(DSH) 微虚拟机、`execd` 双向导入导出、清空旧节点跨节点恢复、沙箱零业务 Token | `T04`, `T09`, `T12` |
| `T19` | **延后** | [T19 · 【延后】阿里云 Agent Sandbox 极速版（浅休眠短留与 AgenticFS）](cards/T19-deferred-aliyun-sandbox.md) | E1/E2 自动浅休眠、三项时间参数、AgenticFS 动态挂载双侧探针与到期/追问竞争 | `T04`, `T09`, `T17` |
