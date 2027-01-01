# T11 · 来源授权与目标空间接收分开生效

来源空间能把指定版助手交给另一空间，接收管理员可再收紧范围，撤一条依据不误伤另一条。

| 交付范围 | Java · Web |
| --- | --- |
| 前置业务依赖 | `T10` |
| 准入条件 | 依赖未齐只做隔离样例 |

**必读**　[交付规则](../README.md#rules) · [16-资源广场与分发](../../设计/技术设计/16-资源广场与分发/README.md) · [企业接入数据库设计](../../设计/评审稿/企业接入数据库设计.md#cross-space-schema) · [10-资源广场与授权](../../设计/交互设计/10-资源广场与授权/README.md) · [业务空间与成员消息](../../设计/业务空间与成员消息.md) · [工程规范](../../../AGENTS.md)

## 代码落点与分工

- [Java 授权接收](../../../apps/api-java/src/main/java/io/mira/platform/release/Bindings.java)与 [Hono 授权接收](../../../apps/api-hono/src/modules/release/bindings.ts)按依据收窄和撤回。代付方在[授权面板](../../../apps/web/src/modules/workbench/agent/components/SharingBoard/index.vue)独立同意或终止代付。[Java 计费](../../../apps/api-java/src/main/java/io/mira/platform/release/Funding.java)和 [Hono 计费](../../../apps/api-hono/src/modules/release/funding.ts)分别核对付费依据。用[接收用例](../../../tests/platform/db03-release.test.mjs)、[代付计量](../../../tests/platform/db03-sponsor.test.mjs)和[代付交互](../../../apps/web/tests/integration/agents/db03-sponsorship.integration.ts)核对费用、撤回和阅读权。
- [Java 独立交付](../../../apps/api-java/src/main/java/io/mira/platform/jobs/JobRecipients.java)与 [Hono 独立交付](../../../apps/api-hono/src/modules/jobs/recipients.ts)逐次核对原授权和接收人。[收件箱](../../../apps/web/src/modules/workbench/tasks/components/ReceivedAnswers/index.vue)只展示获准的首轮纯文本整答。用[交付隔离](../../../tests/platform/db03-recipients.test.mjs)和[收件交互](../../../apps/web/tests/integration/tasks/db03-delivery.integration.ts)核对改收件人、旧链接失效和原会话隔离。

## 存储、接口与约束

- `026/197` 给出来源上限与逐条受众。`055/060/062/037` 在各自本地关系保留可追溯接收依据。使用关系区分空间接收、个人直授与受托执行，直授不虚构空间。
- `/api/v1/grants/` 支持授予、影响预览、撤回，`/api/v1/bindings/` 支持接收、收窄、按依据撤回。核版本、用途、接收方、计费、期限、成员代次和独立审批。生效范围取交集，禁止拼接多条许可扩大范围。

## 必测正反例

关联验收　[X01–04](../03-agent-versions-and-sharing.md#x01) · [X10–16](../03-agent-versions-and-sharing.md#x10) · [DA03](../../设计/评审稿/数据库验收场景.md#da03)

1. 同一版本对两空间以不同字段开放，再给一人直授。撤一个 `basis_id` 仅移除该依据，既有任务按原路径重核，禁止自动换到更宽权限。
2. 来源收紧即时阻断受影响路径，扩大时不自动放宽接收。目标管理员转授、自审、改来源或成员重入复活旧权均拒。

## 完成定义

```sh
set -e
mvn -f apps/api-java/pom.xml test
npm run platform:verify
npm run typecheck -w @mira/web && npm run test:web && npm run build -w @mira/web
npm run test:architecture
```

**范围外与回退**　不把一次委托做成永久授权。回退以更高修订收紧，已发业务仍按原号查。
