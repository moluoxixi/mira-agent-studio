# T19 · 【延后】阿里云 Agent Sandbox 极速版（浅休眠短留、超时销毁与 AgenticFS）

> **状态：已按用户要求延后（DEFERRED）** — 本卡不阻塞 `T01–T18` 主线交付与上线验收；待阿里云正式账号、地域、VPC、RAM 角色、AgenticFS 接入点及实联放行通知就绪后，直接将本文件交给 AI 编码代理执行即可。

| 字段 | 内容 |
| --- | --- |
| 编号 / 阶段 | `T19` · 延后批次（可随时独立启动，不影响 `T17` OpenSandbox Fast 主线） |
| 目标端 | `packages/runner/` · `apps/executor/` · `apps/api-java` · `apps/web` (`settings/environments`) · `platform/tools/aliyun-sandbox/` |
| 前置业务依赖 | `T04`, `T09`, `T17`（复用统一沙箱套件与固定目录契约） |
| 外部阻塞条件 | 需人工提供阿里云账号、地域、VPC、`vSwitchIds`、安全组、RAM 执行角色 ARN、AgenticFS 独立接入点与实联放行通知 |

## 1. 一句话成品目标

在 `packages/runner`、`apps/executor` 与控制面实联交付 **阿里云 Agent Sandbox 极速版（E1 Codex / E2 DSH）**：支持三项时间参数（`timeoutSeconds` / `idleDestroySeconds` / `saveReserveSeconds`）、云端自动浅休眠与超时显式 `kill`（禁用深休眠）、普通成功轮限时短留算力复用、AgenticFS 独立接入点动态挂载与双侧随机探针验证，以及销毁后新建沙箱挂隔离副本恢复原生会话。

## 2. 必读权威文档与工程规范

- 沙箱生命周期与阿里云规范：[docs/设计/沙箱生命周期与会话恢复.md](../../docs/设计/沙箱生命周期与会话恢复.md)（第 1–3、5 节）
- 保管到期竞争与双沙箱图：[docs/设计/技术设计/11-运行环境/README.md](../../docs/设计/技术设计/11-运行环境/README.md)（`10-保管到期与追问竞争.svg`、`11-双沙箱生命周期与目录边界.svg`）
- 现有本地模拟工具：[platform/tools/aliyun-sandbox/README.md](../../platform/tools/aliyun-sandbox/README.md) · [tests/platform/aliyun-sandbox.test.mjs](../../tests/platform/aliyun-sandbox.test.mjs) · [tests/platform/aliyun-recovery.test.mjs](../../tests/platform/aliyun-recovery.test.mjs)

## 3. 精确代码落点与边界红线

- **适配器与节点**：`packages/runner/src/sandbox.ts`（阿里云极速版实联适配器）、`apps/executor/src/`、`apps/api-java/.../Environments*.java`、`NodeService.java`
- **红线**：
  1. **三项时间与动作**：`timeoutSeconds` 必填且超时显式 `kill`（**禁用 `onTimeout=pause` 与深休眠**）；`idleDestroySeconds`（0 表示不保留）从成功交还且停写开始计时，读历史/探活/刷新不重置计时且不做保活续期；`saveReserveSeconds` 为正且小于可用窗口，时间不足立即封写；无云端浅休眠信号时只展示「已保留，云端状态未确认」，严禁伪造休眠状态或节省金额；
  2. **短留仅复用物理算力，绝不复用旧运行**：仅限交互式入口成功问答、子运行已清、业务核清、保存完整且可证清场；终止 Harness 及全部后代、撤销写权与旧代理后才封旧实例为 `detached` 并移交保管；追问排他认领时必须开新 `jobId/runId/instanceId` 与双租约；审批等待、撤权、失败、试跑、定时与协作子运行一律销毁；
  3. **AgenticFS 动态挂载与双侧探针**：按受限接入点、RAM 角色、VPC 与子目录动态挂载到 `/mnt/mira`（路径 ≤128 字符，自动 TLS，不发送未定义字段）；启动 Harness 前必须完成**存储端预写→沙箱回读**与**沙箱写随机探针→存储端独立读回**双侧校验，并验证父目录、其他工作区与版本库不可达；
  4. **到期与追问竞争**：保管态仅允许一次原子条件更新转为「已认领」或「正在销毁」，已发销毁请求禁止认领；本地模拟结果标为「模拟通过，未实联」，实联前禁止开放正式环境绑定。

## 4. 必测用例（实联验收）

1. E1（Codex）与 E2（DSH）基础五项 + AgenticFS 双侧探针 + 越界访问父目录/其他工作区拒绝；
2. 短留命中：普通成功问答保存文件 → 窗口内追问排他认领同一物理资源（新 `runId`/`instanceId`）直接续办；
3. 超时销毁与重建：超过 `idleDestroySeconds` 或触发审批等待/撤权后物理销毁 → 次日追问新建沙箱重新挂载隔离副本，完整恢复确认文件与 Codex/DSH 原生会话；
4. 到期与追问并发竞争、创建回执丢失「核对原申请」三分支回归。

## 5. 验收命令与完成定义（DoD）

```sh
npm run platform:probe:aliyun
node --test tests/platform/aliyun-sandbox.test.mjs tests/platform/aliyun-recovery.test.mjs
npm run platform:verify
```

- 实联通过后在环境管理页解除「模拟通过，未实联」限制，允许正式绑定 E1/E2。
