# T17 · OpenSandbox Fast Sandbox 跨节点恢复与固定目录零 Token 契约

> **用法**：直接交给 AI 编码代理执行。严禁本地 `git push`。

| 字段 | 内容 |
| --- | --- |
| 编号 / 阶段 | `T17` · 第六批（核心沙箱主路径，阿里云 `T19` 已延后，本期以此路径交付正式隔离运行与跨节点恢复） |
| 目标端 | `packages/runner/` · `apps/executor/` · `deploy/sandbox/` · `apps/api-java` (`NodeService.java`, `Environments*.java`) · `apps/web` (`settings/environments`) |
| 前置业务依赖 | `T04`, `T09`, `T12` |
| 共用文件写锁 | `packages/runner/src/sandbox.ts`、`harness.ts`、`runtime-protocol.ts`、`apps/executor/src/`、`apps/api-java/.../NodeService.java` |

## 1. 一句话成品目标

在 `packages/runner`、`apps/executor` 与 `apps/api-java` 完整交付 **OpenSandbox Fast Sandbox（E3 Codex / E4 DSH）** 正式执行路径：按运行新建微虚拟机、经 `execd` 与受信持久库双向校验导入/导出不可变工作区版本、保存后立即释放微虚拟机、**清空原执行节点后在另一节点恢复工作文件与 Codex/DSH 原生会话**，并强制保证沙箱内零业务 Token。

## 2. 必读权威文档与工程规范

- 沙箱生命周期与 Fast 契约：[docs/设计/沙箱生命周期与会话恢复.md](../../docs/设计/沙箱生命周期与会话恢复.md)（第 1、2、4、5 节）
- 运行环境与双沙箱图：[docs/设计/技术设计/11-运行环境/README.md](../../docs/设计/技术设计/11-运行环境/README.md)（含 `11-双沙箱生命周期与目录边界.svg`）
- 交互管理页：[docs/设计/交互设计/11-团队与平台设置/README.md](../../docs/设计/交互设计/11-团队与平台设置/README.md)（第 04 节）
- 节点协议参考：[platform/v1/node.md](../../platform/v1/node.md) · [platform/v1/environments.md](../../platform/v1/environments.md)

## 3. 精确代码落点与边界红线

- **SQL 迁移**：DB03 领域 04（模板/套件/环境 `038–044`）、领域 09（节点/实例/资源/双租约，跳过主动暂停 `107–108` 与未启用的预热池 `101`）、领域 10（工作区/挂载/检查点版本/提交头/等待证据 `109–117`）及节点本地 WAL 回执库（`165–166`）
- **共享执行包**（`packages/runner/src/`）：
  - `sandbox.ts`、`harness.ts`、`runtime-protocol.ts`、`leases.ts`、`controller.ts`、`worker-wire.ts`
  - 实现适配 `opensandbox-server 1.3.0` 的 Fast Sandbox 客户端与 `execd` 文件传输校验器
- **独立执行节点**（`apps/executor/src/`）：`main.ts`、`transport/`、`journal/worker-log.ts`（最多支持 16 节点注册、独立签名与 WAL 回执确认）
- **沙箱内入口**：`deploy/sandbox/worker.py`（强制固定路径，校验 `ready / turn / generate / result / request / done` 协议版本 1，单帧 ≤1 MiB）
- **Java 控制面**：`NodeService.java`、`NodeProtocol.java`、`Environments.java`、`EnvironmentsRegistry.java`
- **前端**：`apps/web/src/modules/settings/environments/`（统一「运行环境」入口：模板与发布、企业范围、企业环境、实例与回收、会话工作区；包含「核对原申请」未知创建回执处置）
- **红线**：
  1. **严守 `opensandbox-server 1.3.0` 约束**：创建请求只传支持字段与有限 `timeout`，**严禁传 `volumes`、`secureAccess`、生命周期钩子、`renewalPolicy` 或 `idlePolicy`**；**绝不拿旧 Docker 控制器验收结果签署 E3/E4 放行**；
  2. **保存后立即释放**：Fast Sandbox 微虚拟机每次运行新建，静止写入并提交不可变检查点版本后立刻释放，审批等待、补件、撤权、失败、试跑与协作子运行均必须实退；
  3. **固定路径与安全导入导出**：
     - `/mnt/mira/workspace`（固定 `cwd`）、`/mnt/mira/artifacts`、`/mnt/mira/harness`、私有 Home `/data/mira/codex` 或 `/data/mira/dsh`；
     - 通过 `execd` 写入全新暂存目录，回读长度、文件类型与 SHA 摘要，拒绝符号链接/硬链接/设备文件/越界路径，整版校验完原子切换后才开放给 Harness；禁止整体打包 Home，不带临时锁、套接字、缓存、启动脚本；
  4. **原生会话精准恢复**：Codex 用 `ephemeral=false` + 原 `threadId` 调 `thread/resume`；DSH 核文件集/末位并调 `resume_session`；控制端向模型网关发送时仍须按现权校验重建有效上下文；
  5. **零业务 Token**：沙箱仅持有本次受限调用引用，绝不持有对象存储桶密钥、企业业务 Token、刷新票或访问企业换票端点权限；
  6. **未知创建回执防重**：创建超时/丢响应先分页按请求标记与 Kubernetes UID 核对原资源，结论不明保留占用标记「资源待核对」，禁止重复创建或猜测删除。

## 4. 必测用例（正例 + 反例）

1. **套件五项 + 销毁恢复双验收**：E3（Fast + Codex）与 E4（Fast + DSH）分别通过策略、分配、握手、真实运行、实例回收五项基础验证 + 清空旧节点后跨节点恢复工作文件与原生会话验证；
2. **审批等待与换节点续办**：店长让助手生成库存 Excel 保存到 `/mnt/mira/workspace` → 发起出库进入审批等待 → 确认微虚拟机已释放 → 审批通过后在另一节点恢复文件并继续查单，核对模型网关收到的上下文与合成标记顺序；
3. **导入导出与隔离反例**：
   - 导入包内夹带符号链接或 `../` 越界路径被拒；
   - 未提交版本时强杀微虚拟机，控制端明确暴露缺口而不把残留文件提升为正式版本；
   - 沙箱内尝试外连企业换票端点、读取持久库桶凭据或访问其他工作区全部失败；
   - 传 `volumes` 或拿 Docker 控制器记录尝试发布 E3/E4 套件被服务端拒绝；
4. **节点失联与未知回执**：强杀执行节点后由备用节点核对回收并接续；模拟创建响应丢失进入「核对原申请」三分支（唯一找到补记清理 / 确认未分配退额 / 状态不明保持待核）。

## 5. 验收命令与完成定义（DoD）

```sh
npm run test:runner && npm run test:executor
mvn -f apps/api-java/pom.xml test
npm run platform:verify
npm run test:integration
npm run typecheck -w @mira/web && npm run test:web && npm run test:architecture
```

- 常规与回环测试全绿；在真实 Fast Sandbox 环境（或受控集群验证环境）留下 E3/E4 跨节点清空恢复实测证据。

## 6. 范围外约束

- 阿里云 Agent Sandbox 极速版 + AgenticFS 已明确延后至 `T19`，不阻塞本卡交付；不启用主动暂停表 `107–108` 与旧预热池 `101`。
