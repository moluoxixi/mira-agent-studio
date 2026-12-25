# T06 · Soul 模板管理与 Skills 多版本文件树及受控分发

> **用法**：直接交给 AI 编码代理执行。严禁本地 `git push`。

| 字段 | 内容 |
| --- | --- |
| 编号 / 阶段 | `T06` · 第二批（`T01`、`T02` 完成后启动，与 `T04`、`T05`、`T07` 并行） |
| 目标端 | `platform/v1/` · `apps/api-java` · `packages/domain` · `apps/web` (`resources/{prompts,skills,catalog}`) |
| 前置业务依赖 | `T01`, `T02` |
| 共用文件写锁 | `apps/web/src/modules/resources/{prompts,skills,catalog}/` |

## 1. 一句话成品目标

在 `apps/api-java` 与 `apps/web` 完整落地 **Soul 角色模板库（存模板 / 导入导出 `SOUL.md` / 受控引用 vs 复制）** 与 **Skills 技能包多版本文件树编辑器及受控分发（受控引用 vs 独立副本）**，使 Agent 草稿可直接按精确版本绑定 Soul 与 Skill。

## 2. 必读权威文档与工程规范

- Soul 规则：[docs/设计/技术设计/04-Agent与Soul/README.md](../../docs/设计/技术设计/04-Agent与Soul/README.md)（第 01 节）
- Skills 技术与交互：[docs/设计/技术设计/05-Skills/README.md](../../docs/设计/技术设计/05-Skills/README.md) · [docs/设计/交互设计/03-Skills文件编辑/README.md](../../docs/设计/交互设计/03-Skills文件编辑/README.md)
- 分发模型：[docs/设计/技术设计/16-资源广场与分发/README.md](../../docs/设计/技术设计/16-资源广场与分发/README.md)
- 可复用的共享领域规则：`packages/domain/src/skill.ts`、`skill-files.ts`、`skill-access.ts`、`skill-distribution.ts`、`skill-links.ts`

## 3. 精确代码落点与边界红线

- **SQL 迁移**：DB03 `m_soul_template` / `m_skill(048)` / `m_skill_version(049)` / `m_catalog_item(063)` / `m_transfer(064)`（均以 `(tenant_id, space_id)` 为归属，受控正文进 `m_tenant_content(014)`）
- **Java 控制面**：新建 `io.mira.platform.assets`（`Souls.java`、`Skills.java`、`Catalog.java`、`AssetStore.java`）并接入 `Main.java`
- **前端**：`apps/web/src/modules/resources/prompts/`、`skills/`、`catalog/`，接入 Java 平台接口
- **红线**：
  1. **受控引用防泄密**：以 `reference`（受控引用）共享的 Soul 或 Skill，接收方只能看到获准的名称、版本、能力说明与有效期，**严禁**返回正文源码、文件树明细、下载按钮、另存为自定义稿或借旧版回滚取出正文；
  2. **独立副本隔离**：仅经专门许可的 `copy` 交付才生成本地新资源版本并保留来源谱系（`064`），来源后续撤权不改写已生成的独立副本；
  3. **文件树安全**：Skill 文件路径拒绝越界（`..`）、绝对路径、空文件/超额打包、非法扩展名与隐式覆盖；更新 Skill 新版本绝不自动改变已发布 Agent 绑定的旧版本；
  4. **单次导入/编辑限制**：保持普通聊天与技能包既有文件数/大小上限不变。

## 4. HTTP 接口契约

- `POST /api/v1/souls/list | get | save | saveVersion | importMd | exportMd | delete`
- `POST /api/v1/skills/list | get | create | saveFiles | publishVersion | diffVersions | distribute | revokeDistribution`
- `POST /api/v1/catalog/list | submit | decide | receive`（支持 `reference` 受控引用与 `copy` 独立副本两类交付模式）

## 5. 前端界面与交互细节

- **Soul 页**：支持列表搜索（正文检索另核阅读权）、模板预览、`SOUL.md` 导入导出；受控引用项明确标明来源、版本与到期时间，隐藏编辑与另存按钮；
- **Skills 页**：左侧多级文件树（增删改文件、预览块）、顶部版本号切换与差异对比、右侧分发与权限受众；受控引用模式下仅展示能力说明与来源核对提示。

## 6. 必测用例（正例 + 反例）

1. Java 单元测试（`AssetsTest.java`）：
   - Soul 版本递增与导入导出往返一致；
   - Skill 多文件保存、版本不可变发布、新版本不影响旧版本引用；
   - **反例**：`reference` 接收方直接调用 `getFiles` / `exportMd` / `copy` 均返回 `403`；来源撤回 `reference` 许可后立即阻断下游引用；Skill 路径注入 `../etc/passwd` 返回 `400`；并发改同一 Skill 草稿版本冲突返回 `409`。
2. 前端与领域测试：跑通 `apps/web/tests/integration/skills/skill-files.integration.ts`、`skill-distribution-vue.integration.ts` 及 `npm run test:domain`、`npm run test:contract`。

## 7. 验收命令与完成定义（DoD）

```sh
mvn -f apps/api-java/pom.xml test
npm run test:domain && npm run test:contract
npm run typecheck -w @mira/web && npm run test:web && npm run test:architecture
```

- 全部通过，且在浏览器实测新建 Skill 多文件版本 + 受控引用分发防泄密生效。

## 8. 范围外约束

- Agent 绑定 Soul/Skill 并多版本发布归 `T10`；跨空间受众上限与本地接收矩阵联合校验归 `T11`。
