# T19 · 阿里云 E1、E2 分别实联、销毁恢复与放行

在获准的真实账号和地域，用 Codex、DSH 分别证明创建、挂载、运行、销毁重建和费用归属。

| 交付范围 | 受信适配器 · 节点 · Java · Web |
| --- | --- |
| 前置业务依赖 | `T38`、`T42` |
| 准入条件 | 须收到另行实联通知并具备获准现场。仅阅读卡片或通过本地模拟都不授权调用云资源。 |

**必读**　[交付规则](../README.md#rules) · [沙箱生命周期与会话恢复](../../docs/设计/沙箱生命周期与会话恢复.md#hub-reference) · [沙箱生命周期与会话恢复](../../docs/设计/沙箱生命周期与会话恢复.md#agenticfs) · [沙箱生命周期与会话恢复](../../docs/设计/沙箱生命周期与会话恢复.md#evidence) · [全平台数据库设计](../../docs/设计/评审稿/全平台数据库设计.md#sandbox-data) · [工程规范](../../AGENTS.md)

## 代码落点与分工

- 沿用[参考项目](../../docs/设计/沙箱生命周期与会话恢复.md#hub-reference)先记绑定、区分新建与复用的顺序。拒绝持久化通道票和仅凭端口监听判定就绪。[回环适配器](../../packages/runner/src/aliyun.ts)核对原申请，[执行节点](../../apps/executor/src/transport/aliyun-runtime.ts)联合[独立存储端](../../platform/tools/aliyun-sandbox/sidecar.mjs)核挂载、版本与清场。
- [Java](../../apps/api-java/src/main/java/io/mira/platform/runtime/RuntimeControl.java)和 [Hono](../../apps/api-hono/src/modules/runtime/service.ts)限制可发布组合，[工作台](../../apps/web/src/modules/settings/environments/pages/platform/index.vue)展示禁用原因。[E1、E2 回环用例](../../tests/platform/aliyun-custody.test.mjs)核对短留、销毁与恢复。用[空节点恢复](../../tests/platform/harness-resume.test.mjs)复核版本缺口和历史输入。

[单实例协议实测](../../docs/设计/沙箱生命周期与会话恢复.md#aliyun-probe)已覆盖创建、标记回读、命令执行与主动清场。E1、E2 组合均未通过现场验收，禁止正式绑定。收到另行通知并取得授权后，按[沙箱验收矩阵](../04-sandbox-and-recovery.md#sa)的 A、C、SA31/32 逐组合留证。

## 存储、接口与约束

- 部署方先核账号、地域、云侧 Team、受信 API 地址与域名、模板、受限凭据保管、角色、VPC、交换机、安全组、AgenticSpace 接入点和清理权。先登记试验额度、并发上界、通过线与清场责任。没有隔离或清理能力不创建。
- 用受信适配器串联 T40–T42 和 T36–T38。按 `040` 逐格绑定构建、模板、网络、数据通道、存储、引擎与恢复格式，真实凭证只在受控端使用。`041` 仅依据有效实证单独发布。短留需额外证明清场、旧写权失效和到期竞争。
- 先以禁短留模式验证销毁重建，再验短留。单项不通过只关闭对应能力。已发布配置失效时不得换路径。计算、挂载访问、活动副本、持久存储、预算与清理回执各自核销。

## 必测正反例

关联验收　[SA05–08](../04-sandbox-and-recovery.md#sa05) · [SA24–36](../04-sandbox-and-recovery.md#sa24) · [SA50–56](../04-sandbox-and-recovery.md#sa50) · [DA09](../../docs/设计/评审稿/数据库验收场景.md#da09)

1. 阻断执行节点调用旧 Docker 控制器，E1 与 E2 分别核五项和双向探针，修改工作簿、销毁、隔日新建、原号继续。记录真实模型输入的合成标记、Java 重读答案、底层终止、旧写入失效及无跨工作区读取的证据。
2. 丢创建、连接或删除响应、存储单向、错权限、换区域、旧挂载可写、短留追问碰到销毁。另核连接前后 `endAt` 和旧通道拒绝证据。旧节点仍能发令或读写时禁用短留。未决时保留占用。没有云端信号时不能认定为浅休眠。跨账期以资源和时间段去重。
3. T24、T13 就绪后另跑审批后仅查单及跨组合委托，等待和子运行无保管。未做这些用例时不得宣称对应业务链已通过。

## 完成定义

```sh
set -e
mvn -f apps/api-java/pom.xml test
npm run platform:verify
node --test tests/platform/aliyun-sandbox.test.mjs tests/platform/aliyun-custody.test.mjs tests/platform/harness-resume.test.mjs
npm run test:runner && npm run test:executor
npm run test:integration
npm run typecheck -w @mira/web && npm run test:web && npm run build -w @mira/web
npm run test:architecture
```

上列命令只验本地回归。另按 SA 矩阵逐格记录请求号与次数、到期变化、配额、清理与账单，只留脱敏凭证。未验显示“未实联”，只有本地样本已通过时才显示“模拟通过，未实联”。

**范围外与回退**　不要求先完成 Fast，也不阻塞 Java 主线。回退先停新领与短留，核清旧资源、账单及版本后再撤接入点，保全材料不删。
