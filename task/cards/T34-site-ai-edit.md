# T34 · 隔离编辑看板，旧版另存新稿

AI 编辑期间访客继续看到原发布版，作者能从旧版另存新稿并重新发布。

| 交付范围 | Java · 执行包 · Web |
| --- | --- |
| 前置业务依赖 | `T16` |
| 准入条件 | 另核 AI 编辑隔离、时限和旧稿恢复规则，并有 T17 或 T19 对应组合的编辑隔离证明。 |

**必读**　[交付规则](../README.md#rules) · [17-文件与数据](../../docs/设计/技术设计/17-文件与数据/README.md) · [10-资源广场与授权](../../docs/设计/交互设计/10-资源广场与授权/README.md) · [沙箱生命周期与会话恢复](../../docs/设计/沙箱生命周期与会话恢复.md) · [待决定事项](../../docs/设计/README.md#pending) · [工程规范](../../AGENTS.md)

## 代码落点与分工

- [Java 编辑](../../apps/api-java/src/main/java/io/mira/platform/authoring/AuthoringEdit.java)和 [Hono 编辑](../../apps/api-hono/src/modules/authoring/edit.ts)核基版、期限和模型权限，保存候选。[Java 隔离执行](../../apps/api-java/src/main/java/io/mira/platform/runtime/RuntimeIsolation.java)与 [Hono 隔离执行](../../apps/api-hono/src/modules/runtime/isolation.ts)负责预留和释放占用。[看板编辑页](../../apps/web/src/modules/resources/authoring/pages/platform/SiteDesk.vue)将另存新稿与审核发布分开。
- 用[编辑与回滚用例](../../tests/platform/db03-sites.test.mjs)和[候选到期测试](../../apps/web/src/modules/resources/authoring/composables/useExpiration.test.ts)核对中断、撤权、旧修订和线上版本不变。本机只验证隔离演练，正式开放仍须取得 T17 或 T19 对应组合的编辑隔离证明。

## 存储、接口与约束

- `144` 绑定操作者、稿件、基版、工作区与截止时间。按[工作台接口](../../apps/web/src/modules/resources/authoring/api.ts)，`/api/v1/siteedit/` 下的 `aiEdit` 只生成候选，`saveDraft` 和 `restoreAsDraft` 只另存新稿。经 `/api/v1/sites/` 下的 `preview`、`publish` 和 `review` 完成预览、送审及独立确认后才切换 `143/145` 的线上版本。未保存预览只用标明来源的示例数据。
- 每次编辑独立受限环境，按 T31 预留、T37 封存，离开页面和网络中断不代表已发布。恢复旧稿不带旧库存、凭据、分享链接或授权。

## 必测正反例

关联验收　[F4–F5 编辑与分享](../../docs/设计/方案多维度审核报告.md#conditional-ux) · [SA33](../04-sandbox-and-recovery.md#sa33) · [SA40](../04-sandbox-and-recovery.md#sa40) · [G08](../03-agent-versions-and-sharing.md#g08) · [DA13](../../docs/设计/评审稿/数据库验收场景.md#da13)

1. v1 编辑中断时访客仍见完整 v1。保存并重新预览后才发布 v2。恢复 v1 得到新草稿，仍需审核与确认。
2. 旧修订抢发、编辑中撤权、模型调用企业写工具、未验证套件和直接修改线上版本均被阻断，失败没有遗留可写实例。

## 完成定义

```sh
set -e
mvn -f apps/api-java/pom.xml test
npm run platform:verify
npm run typecheck -w @mira/web && npm run test:web && npm run build -w @mira/web
npm run test:runner && npm run test:executor
npm run test:architecture
```

**范围外与回退**　Fast 路径不要求阿里云实联，未经核准不能更换套件。停新编辑，保留线上版本与最后已核稿，未知发布查原号。
