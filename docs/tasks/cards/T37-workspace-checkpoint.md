# T37 · 确认整版工作区后才能切换和恢复

在另一节点只恢复最后确认的完整文件集，写入中断时明确展示缺口。

| 交付范围 | Java · 节点 · 执行包 |
| --- | --- |
| 前置业务依赖 | `T36` |
| 准入条件 | 依赖未齐只做隔离样例 |

**必读**　[交付规则](../README.md#rules) · [沙箱生命周期与会话恢复](../../设计/沙箱生命周期与会话恢复.md#native) · [全平台数据库设计](../../设计/评审稿/全平台数据库设计.md#sandbox-data) · [11-运行环境](../../设计/技术设计/11-运行环境/README.md) · [工程规范](../../../AGENTS.md)

## 代码落点与分工

- [版本库](../../../apps/executor/src/runner/checkpoint.ts)核路径、文件、删除清单和原生位置，回读加密候选，在全新目录恢复后整版切换。[独立节点](../../../apps/executor/src/transport/db03-runtime.ts)协调冻结、保存与清场。
- [Java 保存](../../../apps/api-java/src/main/java/io/mira/platform/runtime/RuntimeWorkspace.java)与 [Hono 保存](../../../apps/api-hono/src/modules/runtime/workspace.ts)登记候选。[Java 结案](../../../apps/api-java/src/main/java/io/mira/platform/runtime/RuntimeTurns.java)与 [Hono 结案](../../../apps/api-hono/src/modules/runtime/turns.ts)在释放或交还时推进可见版本头。[工作台](../../../apps/web/src/modules/settings/environments/pages/platform/index.vue)显示待核和版本缺口。
- [文件集回归](../../../apps/executor/src/runner/checkpoint.test.ts)验证损坏、链接与超额拒绝。[跨节点恢复](../../../tests/platform/harness-resume.test.mjs)和[封存回执丢失](../../../tests/platform/aliyun-custody.test.mjs)验证缺口阻断。按[沙箱验收矩阵](../04-sandbox-and-recovery.md#sa)的 SA13–18、SA37–41 复验。

[参考节点](../../../tests/platform/reference-node.test.mjs)只验独立目录、单槽单写和未知文件保护。真实挂载与跨机存储分别由 T19、T17 验收。

## 存储、接口与约束

- `109–112` 定位工作区、独占副本、挂载或传输请求、唯一可提交写权，`113–117` 保存版本、提交头、等待证据、恢复检查和保全。先封写并静止所有后代，独立回读候选，核版本、长度、摘要、删除项与原生位置。
- `freeze/save` 复核双租约、写入代次和旧头，原子推进版本。提交版本与释放分开。物理卸载不能单独证明版本已提交。保存后默认释放，仅符合 [T42](T42-aliyun-custody.md) 的短留条件才可交还。回包丢失按原键读结果。`mount` 或导入先到全新暂存目录，整版通过后切换。固定 `/mnt/mira/workspace` 为 cwd，同级 `artifacts`、`harness` 分权，版本库对来宾不可见。
- 跨节点先隔离旧写者，校验当前授权与来源再导入。原生位置、文件版本和业务步骤不得混用，恢复本身不触发模型或取票。

## 必测正反例

关联验收　[SA13–18](../04-sandbox-and-recovery.md#sa13) · [SA39](../04-sandbox-and-recovery.md#sa39) · [DA08](../../设计/评审稿/数据库验收场景.md#da08)

1. V1 含中文、零字节与二进制，V2 改名并删除旧文件。清空旧节点，换节点检验逐件摘要、权限与删除清单。模拟保存响应丢失只产生一个 V2。
2. 半包、旧写者迟交、符号或硬链接、设备文件、越界、规范化重名、超额和失权均不得推进版本头。V2 未确认显示缺口，不自动选择 V1 重办。
3. 提交 V2 后、选择收尾动作前重启。按原号只读核清版本，保留未决占用，未完成收尾和成功结案前不得将 V2 自动交给新问题。

## 完成定义

```sh
set -e
mvn -f apps/api-java/pom.xml test
npm run platform:verify
node --test apps/executor/src/runner/checkpoint.test.ts tests/platform/harness-resume.test.mjs tests/platform/reference-node.test.mjs
npm run test:runner && npm run test:executor
npm run test:integration
npm run test:architecture
```

**范围外与回退**　只验证存储交接，共用协议不规定厂商挂载方式。失败隔离候选，保留最后已确认版本和保全记录。
