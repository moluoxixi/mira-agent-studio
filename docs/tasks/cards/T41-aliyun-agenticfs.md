# T41 · 验证 AgenticFS 动态挂载和双向隔离

用独立模拟存储端识别错挂、空目录和单侧可读，让未通过验证的工作区不能启动 Harness。

| 交付范围 | 执行包 · 模拟 |
| --- | --- |
| 前置业务依赖 | `T40` |
| 准入条件 | 仅限回环或进程内替身。无公网、无云密钥、无正式环境证明。 |

**必读**　[交付规则](../README.md#rules) · [沙箱生命周期与会话恢复](../../设计/沙箱生命周期与会话恢复.md#agenticfs) · [沙箱生命周期与会话恢复](../../设计/沙箱生命周期与会话恢复.md#hub-reference) · [11-运行环境](../../设计/技术设计/11-运行环境/README.md) · [工程规范](../../../AGENTS.md)

## 代码落点与分工

- 沿用[参考项目](../../设计/沙箱生命周期与会话恢复.md#hub-reference)在受信侧组装模板和网络参数的方式，排除未下发的 OSS 配置和自动暂停。[挂载适配器](../../../apps/executor/src/runner/aliyun.ts)按[官方动态挂载](https://help.aliyun.com/zh/agent-sandbox/mount-agenticfs-dynamically)生成元数据并验证双向探针。
- [节点](../../../apps/executor/src/transport/aliyun-runtime.ts)与[独立存储端](../../../tools/deploy/aliyun-sandbox/sidecar.mjs)按工作区和写入代次核对活动副本。[参数用例](../../../apps/executor/src/runner/aliyun.test.ts)、[双向探针](../../../tests/platform/aliyun-sandbox.test.mjs)及[封存与换代用例](../../../tests/platform/aliyun-custody.test.mjs)对应[沙箱验收矩阵](../04-sandbox-and-recovery.md#sa)的 SA05–08。

本机仅模拟接入点和存储隔离，真实挂载及旧写权失效由 T19 验证。

## 存储、接口与约束

- 以合成映射构造 `111` 创建挂载申请，T42 再按 T35 的真实绑定结构对照。在创建请求的 `metadata` 内，`fc.sandbox.storage.agenticfs`、`fc.sandbox.network.vpc` 为 JSON 字符串，`fc.sandbox.auth.role` 为受管角色 ARN。核 `userID/groupID/mountPoints`、`serverAddr` 与 `mountDir=/mnt/mira`、`vpcId/securityGroupId/vSwitchIds`。请求不发送 `readOnly/enableTLS`。
- 活动副本与不可变版本隔离。按当前租户、工作区、用途与代次核接入点。子目录不能代替授权。存储端预写随机挑战供来宾读，再由来宾写另一标记供存储端独立读取，核身份和来源版本后清除探针。
- 返回挂载证明或安全拒绝原因，不能以 `volumeMounts` 列表、同名卷或单侧路径存在推断成功。失败时禁止补挂和启动。

## 必测正反例

关联验收　[SA05–08](../04-sandbox-and-recovery.md#sa05) · [DA08](../../设计/评审稿/数据库验收场景.md#da08)

1. 检验 `serverAddr` 与 `mountDir` 长度限制（128 与 129 字符），再独立验证挂载点只能是 `/mnt/mira`。把[旧版模拟器曾接收的空配置](../../设计/方案多维度审核报告.md#sandbox-baseline)作为必须拒绝的反例，再验错误大小写、非字符串配置、空交换机、同名异域和 UID/GID 冲突。模拟错接入点、远端建空、单向可读及旧标记，启动次数全零。
2. 以两个工作区和一个封存区验证双向标记唯一、越界读写拒绝。更换写入代次后，旧通道不能读写当前副本或访问封存区。删除计算实例不删确认版本，新活动目录只含核准副本。

## 完成定义

```sh
set -e
node --test apps/executor/src/runner/aliyun.test.ts tests/platform/aliyun-sandbox.test.mjs
npm run test:runner && npm run test:executor
npm run test:architecture
```

**范围外与回退**　不把参考项目未下发的 OSS 或本仓命名卷改称 AgenticFS。不启用追加或固定卷兜底，隔离未证明则拒绝绑定。
