# Mira 独立身份、门户与 MCP 授权网关规范

适用于 `services/identity/`、`services/portal/`、`services/gateway/`、`services/stock-mcp/` 与 `services/shared/`。开发与评审同时遵循 [外部工程基准与覆写](../.agents/rules/standards.md) 和 [Mira 跨端红线](../.agents/rules/invariants.md)。

## 独立边界与强制约束

- **数据访问**　新读写按[对象化规范](../.agents/rules/data-access.md)落实到各服务自有仓储，事务与迁移仍由本服务管理。网关的定义和开放修订是授权判断依据。搜索摘要、向量结果和模型建议不能作为发件凭证。旧驱动调用按 [T56](../task/cards/T56-service-repositories.md) 有序收口，保留独立安装与门户可用性。

- **独立部署与独立建库**：`services/gateway/` 独立持库（DB03 网关 14 项），严禁读取 Mira 业务库或借 Mira 转发外部调用。Mira 全部停机时，外部应用（应用自身只读、门户代表用户代办）必须照常办理。
- **双入口分开验权、工具独立开放**：内部入口凭控制端工作负载身份 + 本次执行证明接入并在发件前完成一次最终回验；外部入口逐 HTTP 请求校验 MCP 规范资源、受众、委托与剩余有效期（≤300 秒）。工具按具体标识、版本与字段投影独立开关，绝不以 `readOnlyHint` 或动作码代替工具授权。
- **I6 适配与复用策略（默认 `C`）**：工具开放与业务系统 Token 复用彻底分离。新建业务系统复用策略默认 `reuseMode = C`（按业务系统，发布前须核企业与适配包相容证明）；高敏、签发方绑工具或合规硬隔离显式切 `A`（按工具）；彻底拒绝历史 `B` 模式与 `readGroup`。并发读合并（`coalesceReads`）、刷新族单代互斥与低风险读证据窗口（`evidenceReuseSeconds`）独立开关。
- **四笔账与写操作独占**：网关决策/内部回验、企业端 W 请求、I6 物理解析/命中、外部在线核权/自省分开精确计数，禁止缓存“最终允许结论”。写操作默认 `writeReuse = false` 逐笔独占；补授权回调仅更新授权并暂存待领材料，禁止在回调内直接发件；首次待领清理先落不可再领记录再幂等删保管方。
- **零透传与零落盘明文**：严禁向下游转发入口票或 ID Token；访问票、刷新票与可兑换引用仅存受控内存或受信保管组件，绝不落业务库、审计正文、日志或诊断包。收到 I5 撤权或企业冻结先提交拒绝水位再回执。

## 验证

```sh
npm run authorization:check
npm run test:architecture
```

涉及与 Java 工作台联调或完整契约变更时，另运行 `npm run authorization:verify`。所有新增权限与复用逻辑必须附带跨租户、错受众、撤权、越权自审与丢响应防重反例测试。
