# T06 · 编辑 Soul 和多文件 Skill 并发布不可变版本

作者能往返导入 SOUL.md、维护 Skill 文件树，核对差异后生成独立版本。

| 交付范围 | Java · Web · 领域 |
| --- | --- |
| 前置业务依赖 | `T02` |
| 准入条件 | 依赖未齐只做隔离样例 |

**必读**　[交付规则](../README.md#rules) · [04-Agent与Soul](../../设计/技术设计/04-Agent与Soul/README.md) · [05-Skills](../../设计/技术设计/05-Skills/README.md) · [03-Skills文件编辑](../../设计/交互设计/03-Skills文件编辑/README.md) · [企业接入数据库设计](../../设计/评审稿/企业接入数据库设计.md) · [工程规范](../../../AGENTS.md)

## 代码落点与分工

- Java 的 [Content](../../../apps/api-java/src/main/java/io/mira/platform/content/Content.java) 处理草稿、差异和版本冻结，[SkillPackage](../../../apps/api-java/src/main/java/io/mira/platform/assets/SkillPackage.java) 校验整包。Hono 对照[内容服务](../../../apps/api-hono/src/modules/content/content.ts)与[包校验](../../../apps/api-hono/src/modules/content/skill-package.ts)。
- [Soul 编辑器](../../../apps/web/src/modules/resources/prompts/pages/platform/index.vue)和[Skill 编辑器](../../../apps/web/src/modules/resources/skills/pages/platform/index.vue)共用[版本操作](../../../apps/web/src/modules/resources/catalog/composables/useAssetDesk.ts)，文件树沿用[领域规则](../../../packages/skills/src/files.ts)。回归核对[文件限制](../../../apps/api-java/src/test/java/io/mira/platform/assets/SkillPackageTest.java)、[SOUL.md 字节往返](../../../apps/web/src/modules/resources/prompts/soul.test.ts)、[显式删除](../../../apps/web/src/modules/resources/skills/platformFiles.test.ts)与[发布后重开](../../../tests/platform/db03-assets.test.mjs)。

## 存储、接口与约束

- `047 m_soul_version`、`048 m_skill_draft`、`049–051` 记录版本、文件与回执，受控正文走 `014`。租户、归属空间、修订和摘要一起校验，读取正文单独授权。
- `/api/v1/souls/` 的导入、编辑、导出及 `/api/v1/skills/` 的保存文件、版本差异、发布必须携带预期修订和原号。整批先校验再切换，删除要显式列出。

## 必测正反例

关联验收　[BA22–24](../01-identity-and-space.md#ba22) · [EA72–73](../01-identity-and-space.md#ea72) · [DA04](../../设计/评审稿/数据库验收场景.md#da04)

1. 多层文件树增删改、差异对比和发布后读回，旧版内容与已发布助手的引用均不改变。重复同文返回原版。
2. 越界、重名、超额、非法扩展、无权导出及并发覆盖均失败，原稿完整。受控引用不能借另存或回滚取得源码。

## 完成定义

```sh
set -e
mvn -f apps/api-java/pom.xml test
npm run platform:verify
npm run test:skills && npm run test:contracts && npm run test:contract
npm run typecheck -w @mira/web && npm run test:web && npm run build -w @mira/web
npm run test:architecture
```

**范围外与回退**　分发、接收、撤回见 T22。保持现有文件限制，失败仅丢弃本次未提交候选。
