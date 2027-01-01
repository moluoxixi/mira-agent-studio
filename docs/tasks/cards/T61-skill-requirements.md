# T61 · 为同一技能声明可替换的业务依赖

一个技能在两个空间分别匹配各自的库存来源，所需字段、单位与禁令随技能版本生效。

| 本轮状态 | 本地已实现 |
|---|---|
| 牵头 | 技能与词表 |
| 直接前置 | `T60`、`T06` |
| 关联验收 | [AI12](../05-ai-creation-and-data-access.md#ai12) |

**必读**　[工程规范](../../../AGENTS.md) · [交付规则](../README.md#rules) · [技能依赖](../../设计/技术设计/05-Skills/README.md#05-可复用的业务依赖) · [多文件采纳](../../设计/交互设计/03-Skills文件编辑/README.md#03-从业务做法起草或修改技能) · [业务口径](../../设计/AI辅助创建与能力匹配.md#skills) · [接口与存储](../../设计/评审稿/能力目录与创作契约.md#commands)

## 代码落点与分工

[依赖编辑器](../../../apps/web/src/modules/resources/skills/components/RequirementEditor/index.vue)按[技能契约](../../../packages/contracts/src/skills.ts)维护依赖，与文件树交给 [Java 包校验](../../../apps/api-java/src/main/java/io/mira/platform/assets/SkillPackage.java)和 [Hono 包校验](../../../apps/api-hono/src/modules/content/skill-package.ts)共同定版。两端按 [Java 规则](../../../apps/api-java/src/main/java/io/mira/platform/assets/SkillRequirements.java)和[共享领域规则](../../../packages/skills/src/requirements.ts)核对源系统、字段与禁令。

## 存储、接口与红线

每项声明稳定需求号、动作、业务粒度、输入来源、必要输出、单位、时效、可否替代、禁令及必要来源。明确必需与可选。已确认要求、词条版本和多文件树共同定版。统一要求显式声明依赖，无依赖写空集合。来源未核完不能宣称无依赖。

## 必测正反例

1. 同一补货技能在甲空间明确接受获准系统甲，在乙空间允许满足同口径的系统乙。改为限定系统甲后生成新包版，旧版引用和已绑定正式版保持原状。
2. 计件和计箱无确认换算、实时要求靠手填、必需依赖成环和禁止下单却含必下单步骤均指出冲突。可存未完成稿，不能声明可执行。仅有引用权者不能复制文件。

## 完成定义

**本地核对**　`MIRA-REQUIREMENTS.json` 与技能文件共同计算摘要。限定系统另发版本，旧绑定保持原要求。[两空间匹配](../../../packages/skills/src/requirements.test.ts)覆盖按商品换算、过时来源、环路和手填冲突，[双端试跑准入](../../../tests/platform/db03-release.test.mjs)验证缺少必需来源可暂存，试跑前必须补齐。

用[文件测试](../../../apps/web/src/modules/resources/skills/platformFiles.test.ts)、[包校验](../../../apps/api-hono/src/modules/content/skill-package.test.ts)与[双端资产](../../../tests/platform/db03-assets.test.mjs)给出同一格式不同业务版本的整包往返、版本摘要、必需和可选缺项报告。完整跨源选择由 T67 验。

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

**范围外与回退**　不把具体企业工具硬写入通用技能。变更核验失败时保留原稿，不提交不完整的包。
