# T12 · 正式提问只建一笔任务并按原绑定执行

店长提交一次正式提问，即使响应丢失或关闭工作台，也能取回同一任务和获准答案。

| 交付范围 | Java · Web · 节点 |
| --- | --- |
| 前置业务依赖 | `T26` |
| 准入条件 | 依赖未齐只做隔离样例 |

**必读**　[交付规则](../README.md#rules) · [10-对话与任务](../../设计/技术设计/10-对话与任务/README.md#同一事项续办和新请求的界线) · [21-跨模块调用链](../../设计/技术设计/21-跨模块调用链/README.md) · [11-运行环境](../../设计/技术设计/11-运行环境/README.md) · [企业接入数据库设计](../../设计/评审稿/企业接入数据库设计.md#release-model) · [工程规范](../../../AGENTS.md)

## 代码落点与分工

- [Java 受理](../../../apps/api-java/src/main/java/io/mira/platform/jobs/Jobs.java)和 [Hono 受理](../../../apps/api-hono/src/modules/jobs/jobs.ts)先核原提交可见性，再按摘要取回受理凭证。版本下线后，原凭证、答案阅读和新执行分别判权。[执行节点](../../../apps/executor/src/transport/db03-runtime.ts)领取时由 [Java](../../../apps/api-java/src/main/java/io/mira/platform/runtime/RuntimeLease.java)或 [Hono](../../../apps/api-hono/src/modules/runtime/leases.ts)核任务和实例租约。
- [对话页](../../../apps/web/src/modules/workbench/chat/pages/db03/index.vue)断线后沿用原提交号和原文，[任务客户端](../../../apps/web/src/modules/workbench/tasks/client.ts)校验回执中的版本、使用依据和付款条件。用[任务用例](../../../tests/platform/db03-jobs.test.mjs)、[租约用例](../../../tests/platform/db03-runtime.test.mjs)和[提交交互](../../../apps/web/tests/integration/tasks/db03-transport.integration.ts)核对并发、重启、撤权和原号回读。

## 存储、接口与约束

- 正式入口统一 `POST /api/jobs`。工作台和隔离样本按同一契约提交，废弃入口不另做兼容读取或第二处写入。按租户、主体、渠道和提交号查 `088 m_submission`，先核可见性再比原请求。同文回原号，异文 `409 SUBMISSION_CONFLICT`。
- 同一事务固定 `085/086` 会话与绑定、`087` 任务、`088` 提交、`090` 尝试和 `123` 首事件，返回任务号、尝试和选版摘要。使用关系、付款、接收人与用户确认不同即停止。排队、预约和首次确认不建根运行。
- 领取才建 `097`。复用 T36 的 `091/104` 双租约和 `099` 收尾、T37 的版本证明，本卡维护 `092/093/095` 的步骤、等待及命令。取消、补件、失败重试先核原号和代次，终态与事件同提交。普通输入 `163`、文件 `067/135`、引用及谱系 `137/138` 同步按来源授权，不开专项表。

## 必测正反例

关联验收　[BA27–33](../01-identity-and-space.md#ba27) · [MV12–13](../03-agent-versions-and-sharing.md#mv12) · [DA10](../../设计/评审稿/数据库验收场景.md#da10)

1. 同一提交并发与响应丢失只建一个任务。默认变化或版本下线后合法重放仍回原号，换付款人冲突，丢权不透露存在性。清空客户端后仍可读最终结果。
2. 伪造套件覆盖、旧租约迟到、收尾提交故障和双节点同时接管，核无第二次执行或结算，无部分终态。只补回执不创建新尝试。

## 完成定义

```sh
set -e
mvn -f apps/api-java/pom.xml test
npm run platform:verify
npm run test:skills && npm run test:contracts && npm run test:contract
npm run typecheck -w @mira/web && npm run test:web && npm run build -w @mira/web
npm run test:runner && npm run test:executor
npm run test:integration
npm run test:architecture
```

**范围外与回退**　进度流、受控写入和 13 份材料分别见 T27、T24、T28。暂停新领取时只完成受限清理和原号核对。
