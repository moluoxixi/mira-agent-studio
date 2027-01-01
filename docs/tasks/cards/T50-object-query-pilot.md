# T50 · 用草稿翻页和并发保存验证对象化读写

把同一秒写入的草稿和版本逐页读全，两个窗口同时改稿只保留一次有效变更。

| 本轮状态 | 本地已实现 |
|---|---|
| 牵头 | 数据与契约 |
| 直接前置 | `T25`、`T45` |
| 关联验收 | [AI01](../05-ai-creation-and-data-access.md#ai01) |

**必读**　[工程规范](../../../AGENTS.md) · [交付规则](../README.md#rules) · [对象化数据访问](../../../.agents/rules/data-access.md) · [迁移核对](../../设计/评审稿/双后端一致性与防漂移.md#object-rollout)

## 代码落点与分工

[草稿与版本](../../../apps/web/src/modules/workbench/agent/components/DraftList/index.vue)和[共享授权](../../../apps/web/src/modules/workbench/agent/components/SharingBoard/index.vue)共用[分页客户端](../../../apps/web/src/modules/workbench/agent/client.ts)。用[发布域查询对象](../../../spec/control/domains/release/queries.json)和[编译器](../../../tools/database/query-objects.ts)生成双端仓储与[参数化语句](../../../spec/control/domains/release/statements.sql)。[Java](../../../apps/api-java/src/main/java/io/mira/platform/release/Agents.java) 与 [Hono](../../../apps/api-hono/src/modules/release/agents.ts)分别经本端事务入口执行，分页使用[草稿与正式版索引](../../../spec/control/domains/release/004.sql)。

## 存储、接口与红线

`/api/v1/agents/list` 必传 `kind` 区分草稿和正式版。查询对象绑定受信范围、投影、状态、排序和末键，`/api/action` 的 `agent.save` 带稿号、请求号和预期修订。同批移除无参列表、全量返回、手写定义和位置参数调用。直接交付共享对象定义与双端参数化产物，禁止另设适配旧格式的端点。

## 必测正反例

1. 让两位作者在同毫秒创建 41 份可见性不同的草稿及多个正式版。以每页 20 条遍历，分别对照有权全集与顺序，归档最新稿后旧修订不得重现。共享页能选到排在末页的有效版。
2. 无种类、换租户或混用游标均拒绝。两个窗口改同一修订只成功一次。向检查器投喂业务层裸 SQL、位置参数、任意列和对象内原始片段均应失败，合法驱动与迁移放行。

## 完成定义

**本地核对**　移除无参整包列表，草稿与正式版按 `drafts`、`versions` 分页。[双端样例](../../../tests/platform/db03-release.test.mjs)核对同毫秒 41 条记录按 20、20、1 返回，归档后旧稿不重现，两个分页索引均命中，双窗保存只增加一个修订。[跨页选择](../../../apps/web/tests/integration/agents/db03-pages.integration.ts)验证末页有效版，[架构检查](../../../tests/architecture/query-objects.test.ts)核对生成差异并拒绝裸 SQL 与位置参数。

在[分页契约](../../../packages/contracts/src/agent-studio.test.ts)与[工作台测试](../../../apps/web/src/modules/workbench/agent/studio.test.ts)保留分页和修订断言。交删除项、调用方清单、生成差异检查与代表页的查询计划。后续每卡实际运行新增断言。

```sh
set -e
npm run test:architecture
node tools/database/db03-manifest.mjs
mvn -f apps/api-java/pom.xml test
npm run typecheck -w @mira/api-hono && npm run test:hono && npm run build -w @mira/api-hono
npm run test:contracts && npm run test:skills && npm run test:contract
npm run typecheck -w @mira/web && npm run test:web && npm run build -w @mira/web
npm run platform:verify
npm run authorization:verify
```

**范围外与回退**　不引入通用 ORM 或兼容分支。未通过则停止合入，在独立样本上修正。现有资料与已发业务单不得清空。
