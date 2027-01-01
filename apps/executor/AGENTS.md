# Mira 执行节点与隔离沙箱工程规范

适用于 `apps/executor/` 与[沙箱准备工具](../../tools/deploy/sandbox.ts)。开发与评审同时遵循 [外部工程基准与覆写](../../.agents/rules/standards.md) 和 [Mira 跨端红线](../../.agents/rules/invariants.md)。

## 职责与边界

- [sandbox](sandbox/) 包含随执行节点部署的控制器、来宾程序、镜像和安装清单。控制器从应用内定位，工作区运行数据保存在安装的 `.runtime/` 目录。
- `src/runner/` 承载执行协议、双租约、沙箱适配与运行控制。其他应用不能导入执行节点代码。控制面和节点间的 TypeScript 消息类型见[执行契约](../../packages/contracts/src/execution.ts)，Hono 与执行节点共用[签名实现](../../packages/server/src/runtime-grant.ts)。
- `apps/executor/src/` 承载独立执行节点（`main.ts` 启动、`transport/` 节点通信、`journal/` WAL 本地回执日志），节点只保存限量的响应凭证与序号，不持久化提示词原文、模型答案或长期业务凭据。

## 强制约束

- **固定目录与零业务 Token**：沙箱仅通过固定路径承载受控内容——`/mnt/mira/workspace`（固定 `cwd`）、`/mnt/mira/artifacts`、`/mnt/mira/harness` 及私有 Home（`/data/mira/codex` 或 `/data/mira/dsh`，按清单重建，禁止整体打包 Home）。沙箱内严禁写入业务 Token、刷新票、存储桶凭据或开放直连企业换票端点。
- **OpenSandbox Fast Sandbox 主路径纪律**：适配锁定的 `opensandbox-server 1.3.0`，只发送支持字段与有限 `timeout`，严禁透传 `volumes`、`secureAccess`、生命周期钩子、`renewalPolicy` 或 `idlePolicy`。禁止拿旧 Docker 控制器结果签署 Fast Sandbox 放行。
- **安全导入导出与跨节点恢复**：经 `execd` 写入全新暂存目录并核验路径、文件类型、长度、删除清单与摘要，拒绝符号链接、硬链接、设备文件与越界路径；整版校验后原子切换。保存前静止写入，导出候选独立回读并提交版本后立即释放微虚拟机；跨节点恢复须清空原节点验证。
- **双租约、未知回执与隔离防重**：执行权按任务租约与实例租约双重裁决，旧代次迟到写回直接拒绝；创建超时或丢响应时先按原请求标记与提供方唯一标识核对，结论不明保持「资源待核对」并保留占用，禁止重复创建或猜测释放。
- **阿里云沙箱口径**：阿里云 Agent Sandbox（E1/E2 + AgenticFS）当前已延后，不阻塞 Fast Sandbox 主线；本地模拟结果标明「模拟通过，未实联」，不得据此开放正式环境绑定。

## 验证

```sh
npm run test:runner
npm run test:executor
npm run test:architecture
```

涉及跨进程节点接管或隔离容器变更时，另运行 `npm run test:integration` 或 `npm run test:isolated`。
