# T22 · 分发受控引用与经许可的独立副本

来源管理员能分发指定资产版本，接收方看到的内容和可操作范围与交付方式一致。

| 交付范围 | Java · Web · 领域 |
| --- | --- |
| 前置业务依赖 | `T06` |
| 准入条件 | 依赖未齐只做隔离样例 |

**必读**　[交付规则](../README.md#rules) · [16-资源广场与分发](../../docs/设计/技术设计/16-资源广场与分发/README.md) · [10-资源广场与授权](../../docs/设计/交互设计/10-资源广场与授权/README.md) · [企业接入数据库设计](../../docs/设计/评审稿/企业接入数据库设计.md#cross-space-schema) · [工程规范](../../AGENTS.md)

## 代码落点与分工

- Java 的 [Db03Content](../../apps/api-java/src/main/java/io/mira/platform/Db03Content.java) 和 [Hono 内容服务](../../apps/api-hono/src/modules/content/public.ts)按[资产迁移](../../platform/v1/migrations/db03/content/001.sql)记录审核、接收和撤回，使用受控引用时复核来源与版本。
- [资源广场](../../apps/web/src/modules/resources/catalog/pages/platform/index.vue)通过[目录客户端](../../apps/web/src/modules/resources/catalog/client.ts)办理分发与接收。[页面规则测试](../../apps/web/src/modules/resources/catalog/assets.test.ts)核文件清单与禁止转授，[接口回归](../../tests/platform/db03-assets.test.mjs)核三种交付方式、重复接收和撤回后的读取权限。

## 存储、接口与约束

- `026/197` 明确来源许可和主体，`051/063/064` 保存分发目录、接收回执和来源谱系。`/api/v1/catalog/` 提交、审核、接收，`/api/v1/skills/` 分发与撤销按交付号及内容摘要防重。
- `shared` 使用原版，`reference` 每次回源核权，只展示核准的版本、能力说明和期限。`copy` 必须另获复制许可，产生本地身份及处置责任。接收不自动允许转授。

## 必测正反例

关联验收　[EA72–73](../01-identity-and-space.md#ea72) · [X13](../03-agent-versions-and-sharing.md#x13) · [DA04](../../docs/设计/评审稿/数据库验收场景.md#da04)

1. 同一版本分别引用和复制，撤回来源后引用失效，已依法生成的副本按本地责任继续管理。重复接收只生成一个副本。
2. 直接下载、比较旧版或另存引用均不能取得正文。无复制权、不在目标范围或审核者自审均被拒。

## 完成定义

```sh
set -e
mvn -f apps/api-java/pom.xml test
npm run platform:verify
npm run test:domain && npm run test:contracts && npm run test:contract
npm run typecheck -w @mira/web && npm run test:web && npm run build -w @mira/web
npm run test:architecture
```

**范围外与回退**　不负责 Agent 选版或跨版迁移。撤回只收紧受影响路径，已经独立的副本不被自动抹除。
