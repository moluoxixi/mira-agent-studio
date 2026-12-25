# 02　独立 MCP 统一授权网关与默认 C 复用闭环

[返回任务总览](README.md) · 本分册对应以下可直接丢给 AI 编码代理的独立成品任务卡：

| 编号 | 独立成品任务卡 | 核心交付结果 | 前置依赖 |
| --- | --- | --- | --- |
| `T07` | [T07 · 独立 MCP 网关双入口验权、工具独立开放与字段投影](cards/T07-mcp-gateway-dual-entry.md) | 独立网关 `services/gateway`（14 表）、`stock_lookup`/`stock_availability` 独立投影、Mira 停机外部照常 | `T01` |
| `T08` | [T08 · I6 业务 Token 适配、默认 C / 高敏 A 复用、并发合并与 4 笔账](cards/T08-token-reuse-default-c-and-ledger.md) | 新建 `reuseMode` 默认 `C`（高敏切 `A`）、读缓存与并发合并、刷新互斥、4 笔鉴权账本审计 | `T07` |
| `T09` | [T09 · 受控写入、可信意图确认、企业审批与原单回执防重闭环](cards/T09-controlled-writes-and-receipts.md) | 写默认逐笔独占、内部意图确认与门户代办写、`160–162` 原单防重、丢响应查单与 I5 冻结 | `T07`, `T08` |
