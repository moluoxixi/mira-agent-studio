# T39 · 提前验证 Fast 1.3.0 的请求、通道和回收限制

用合成请求判断当前 Fast 版本能否表达隔离要求，在接入业务之前找出必须停下的配置。

| 交付范围 | 执行包 · 隔离环境 |
| --- | --- |
| 前置业务依赖 | 无 |
| 准入条件 | 合成数据和本机替身可立即开始，不触发集群创建。 |

**必读**　[交付规则](../README.md#rules) · [沙箱生命周期与会话恢复](../../设计/沙箱生命周期与会话恢复.md#fast) · [11-运行环境](../../设计/技术设计/11-运行环境/README.md) · [工程规范](../../../AGENTS.md)

## 代码落点与分工

- [Fast 适配器](../../../apps/executor/src/runner/fast.ts)校验模板或镜像请求，按申请号、UID、代次与可信端点核对就绪和停止状态。[本机控制器](../../../apps/executor/src/runner/controller.ts)的 `rehearsalFast` 仅接收 E3、E4 的新建申请。
- [协议用例](../../../apps/executor/src/runner/fast.test.ts)覆盖禁用字段、端点替换、容量不足、丢响应与错 UID。[独立进程用例](../../../tests/platform/node-executor.test.mjs)覆盖节点中断后的原号接管。对照[沙箱验收矩阵](../04-sandbox-and-recovery.md#sa)的 SA01–04。

本机网关用目录模拟资源和就绪状态，真实 `execd` 通道、集群删除及终止证据归 T17。

## 存储、接口与约束

- 对锁定 `opensandbox-server 1.3.0` 的模板、镜像入口分别验证有限 `timeout`、网络、请求标记与 Kubernetes UID。禁止 `volumes`、`secureAccess`、生命周期钩子、`renewalPolicy`、`idlePolicy`。不能表达安全要求时阻断整次分配。
- 用可控服务模拟资源存在、通道可达、进程就绪及删除确认。阻断测试进程调用旧 Docker 控制器，由 `controller.ts` 按合成套件选 Fast 适配器，`execd` 只经受信入口传输。探活不等于授权或就绪。输出仅为 `040` 候选检查材料，无生产写入。

## 必测正反例

关联验收　[SA01–04](../04-sandbox-and-recovery.md#sa01) · [DA09](../../设计/评审稿/数据库验收场景.md#da09)

1. 构造合法模板和镜像两组输入，验证到期从实际分配计时，清理核唯一 UID。模拟错实例、旧代次、缺网络隔离和资源池满。
2. 对每个不支持字段、缺时限、非零短留窗口和不可信端点断言分配前拒绝。响应丢失不产生第二个实例，不能回退 Docker 或 BatchSandbox。

## 完成定义

```sh
set -e
node --test apps/executor/src/runner/fast.test.ts
npm run test:runner && npm run test:executor
npm run test:architecture
```

**范围外与回退**　无需等 Java 正式对话，也不凭此发布。KVM、集群和跨节点结果由 T17 单独签收。
