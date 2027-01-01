# T17 · Fast 跨节点运行与 E3、E4 独立签收

清空首台节点后，另一台 Fast 微虚拟机能继续处理同一份工作簿和已确认的原生会话。

| 交付范围 | 节点 · 执行包 · Java · Web |
| --- | --- |
| 前置业务依赖 | `T38`、`T39` |
| 准入条件 | 需要获准的双节点 Fast 现场，各组合凭本端真实记录单独签收。 |

**必读**　[交付规则](../README.md#rules) · [沙箱生命周期与会话恢复](../../设计/沙箱生命周期与会话恢复.md#fast) · [沙箱生命周期与会话恢复](../../设计/沙箱生命周期与会话恢复.md#evidence) · [全平台数据库设计](../../设计/评审稿/全平台数据库设计.md#sandbox-data) · [11-运行环境](../../设计/技术设计/11-运行环境/README.md) · [11-团队与平台设置](../../设计/交互设计/11-团队与平台设置/README.md) · [工程规范](../../../AGENTS.md)

## 代码落点与分工

- [本机控制器](../../../apps/executor/src/runner/controller.ts)调用[Fast 适配器](../../../apps/executor/src/runner/fast.ts)核对申请和 UID。[独立节点](../../../apps/executor/src/transport/db03-runtime.ts)校验领取签名，从[版本库](../../../apps/executor/src/runner/checkpoint.ts)恢复文件。[Java](../../../apps/api-java/src/main/java/io/mira/platform/runtime/RuntimeControl.java)与 [Hono](../../../apps/api-hono/src/modules/runtime/runtime.ts)分别管理复验和发布，[工作台](../../../apps/web/src/modules/settings/environments/pages/platform/index.vue)展示检查进度及实例状态。
- 用[故障接管](../../../tests/platform/node-executor.test.mjs)、[空节点恢复](../../../tests/platform/harness-resume.test.mjs)和[同版重发](../../../tests/platform/db03-runtime.test.mjs)核对本机记录。按[沙箱验收矩阵](../04-sandbox-and-recovery.md#sa)的 F、C 和对应引擎列分别取证。

本机以独立进程和临时目录模拟节点。KVM、真实 `execd` 传输、微虚拟机终止和 E3、E4 双节点续办均待获准现场验证。

## 存储、接口与约束

- 先验 Kubernetes、KVM、Fastlet、可达的受信存储、模板与受限数据通道。按运行新建，`102/103/111` 关联原申请、UID 与本次副本导入。经 `execd` 导入全新暂存区，T37 整版切换，T38 握手成功才发当轮输入。
- 静止后导出、独立回读并提交版本，完成后立即释放微虚拟机。非零短留在发件前拒绝。审批、撤权、失败、试跑和子运行也要收尾，停止对象不能当已删除。`040/041` 按后端、构建和组合逐格验真后发布。
- 首次核验用隔离任务模拟等待。T24 接通后由 T43 复跑真实审批。未完成的业务联验单列。

## 必测正反例

关联验收　[SA01–04](../04-sandbox-and-recovery.md#sa01) · [SA19–23](../04-sandbox-and-recovery.md#sa19) · [SA31–36](../04-sandbox-and-recovery.md#sa31) · [DA09](../../设计/评审稿/数据库验收场景.md#da09)

1. 阻断执行节点调用旧 Docker 控制器，E3 Codex、E4 DSH 各跑基础五项。节点一修改并保存库存表，确认释放并清空该节点，节点二从权威版本恢复，核文件、原生号、末位、模型入口增量、Java 重读答案及计算资源归零。
2. 丢创建响应、错 UID、旧端点、传输中断和节点失联逐一验证。未决继续占用，未确认版本不可恢复。存储不可达时绝不空盘续办。

## 完成定义

```sh
set -e
mvn -f apps/api-java/pom.xml test
npm run platform:verify
node --test apps/executor/src/runner/fast.test.ts tests/platform/harness-resume.test.mjs
npm run test:runner && npm run test:executor
npm run test:integration
npm run typecheck -w @mira/web && npm run test:web && npm run build -w @mira/web
npm run test:architecture
```

另跑 `npm run test:isolated`。在获准集群按 SA01、SA04、SA19–23、SA31–36 分别提交双节点标识、版本前后摘要、原生位置、实际套件、微虚拟机 UID、终止及用量回执。隔离容器回归不能代替 Fast 实测。

**范围外与回退**　不启用预建用户池或主动暂停。未通过的组合保持禁用，停新领取并按原申请清场。
