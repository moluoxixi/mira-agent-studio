# 05　Skills

[系统设计总入口](../../README.md)　/　[本卷目录](../README.md)　/　上一章 [04 Agent与Soul](../04-Agent与Soul/README.md)　/　下一章 [06 MCP服务与工具](../06-MCP服务与工具/README.md)　/　交互对应 [03 Skills文件编辑](../../交互设计/03-Skills文件编辑/README.md)

**企业接入规则。** 按个人或空间区分草稿和文件。跨空间可授权封装执行、受控引用或经明确许可交付副本。单纯运行不授予下载源码、转授、编辑和导出。

**Skill 是有目录结构、有版本、有使用范围的一组文件。** 主文件说明什么时候使用、怎样处理问题。其他文件可以是示范文本、表格、图片、脚本、配置或二进制材料。元数据投影、可恢复的原始文件和送入推理的内容按三种粒度处理。

## 01　交接复核的文件结构

![交接复核的文件结构](01-交接复核的文件结构.svg)

### 以项目中的交接复核为例

| 包内路径 | 在文件区能做什么 | Agent 实际会得到什么 |
| --- | --- | --- |
| `SKILL.md` | 查看描述和指令，编辑 Markdown 和 YAML 文件头 | 读取解析出的技能说明和正文，按版本进入运行上下文 |
| `references/交接示例.md` | 预览、修改例子，检查相对引用 | 属于可传入的参考资料。示例里的人员和时间仅用于说明格式 |
| `assets/forms/shift.json` | 查看、编辑、替换或随包导出表单结构 | 属于配套文件。多级路径与 JSON 格式均不在运行参考清单内 |
| `scripts/check_handoff.py` | 查看代码、修改文本、替换或下载 | 仅作为源码保存。不会运行，不会注册为工具或随技能发送给模型 |

文件以包内相对路径标识，目录由路径层级推导。编辑区允许修改文本，二进制材料显示大小，不能强行当作文本保存。只有具备导出权才能导出获准的已发布包。

### 文件引用如何工作

包内相对链接按当前文件目录解析，忽略查询和锚点。外部网址、绝对路径和超出包根的路径不能引用本地文件。检查主文件的悬空引用时跳过代码围栏、行内代码和缩进代码。文件改名或删除后须复核剩余引用。

## 02　从需求到可用版本

![从需求到可用版本](02-从需求到可用版本.svg)

### 作者输入与版本提交

- 手动输入的 `SKILL.md` 使用 YAML 头部，`name` 对应目录标识，`description` 对应用途。文件层对路径、同名冲突、类型、大小和包内引用独立校验。
- 辅助生成使用作者确认的需求与获准材料。作者查看逐项差异，选择要采纳的项目，原稿在正式采纳前保持不变。
- 浏览器从 `SKILL.md`、ZIP 或整个技能目录读取文件，核对唯一入口、路径和大小。随包的 `MIRA-REQUIREMENTS.json` 对应独立的依赖声明。
- `POST /api/v1/skills/save` 提交技能标识、请求号、原修订、主文件、依赖及附属文件差异。服务端核实编辑权和来源，返回新修订与摘要。发布后由各 Agent 明确选择版本。

## 03　编辑原件与运行输入

![编辑原件与运行输入](03-编辑原件与运行输入.svg)

### 文件与版本的数据边界

| 对象 | 限制 | 对应行为 |
| --- | --- | --- |
| 名称与目录标识 | 显示名最多 40 字。目录标识最多 64 位，由小写英文、数字和分隔用单连字符组成 | 新草稿可修改。基于已发布技能改版时不能更换名称或标识 |
| 主文件 | ZIP 入口与草稿上限 64 KiB，头部最多 8192 字，用途最多 1024 字，正文最多 8000 字 | 发布时要能正确解析元数据与非空正文。保存草稿允许继续修正 |
| ZIP 与附属文件 | ZIP 最多 512 KiB。最多 64 份附属文件，单份 256 KiB，合计 384 KiB | ZIP 根目录或唯一一层目录下须有一份主文件。文件数不包含主文件 |
| 相对路径 | 最多 200 字、12 层。禁止隐藏项、同名文件与目录冲突、重复入口和依赖缓存目录 | 使用 Unicode 规范化和忽略大小写的名称检查重复 |
| 可用参考文件 | 仅 `references` 或 `assets` 直属 UTF-8 文本，扩展名限 md、txt、csv | 最多 12 份，每份 1 至 12000 字，合计最多 16000 字。参考路径还有 140 字的限制 |
| 草稿 | 当前主体有权编辑的工作副本，主文件、配套文件和依赖共同修订 | 按 `id` 取稿，按 `expectedRevision` 提交修改，冲突后重新加载并核对 |
| 版本材料 | 主文件原文、解析结果、参考资料、配套文件名、大小、编码和 SHA-256 | 按版本和动作读取原件。运行上下文去除主文件原文副本和静态文件清单，避免重复或引入脚本 |

主文件与配套文件都受输入校验。草稿保存会检查疑似访问凭据。发布时还要检查空间权限、来源、基础版本和草稿修订。成功消费草稿与写入版本在同一次变更里完成。若另一窗口先保存，较旧窗口会收到冲突，需要重新打开核对。

## 04　草稿并发与版本发布

![草稿并发与版本发布](04-草稿并发与版本发布.svg)

### 共享范围与六种管理权

个人技能可在草稿阶段使用。发布给其他人前须改为合适的共享范围或解除绑定。空间技能由获准维护者编辑，分享另核资源授权。专属技能须指明消费 Agent 的确切版本或获准岗位及其固定版本，管理权另按人分配。

`read` 可以看原件，`edit` 可以维护，`bind` 可以在 Agent 中选择，`publish` 参与检查含该技能的 Agent 能否上线，`export` 决定能否带走原件，`grant` 决定能否分授。专属技能的编辑、导出或转授权要求同时具备阅读权。岗位只通过获准的任务使用方法，不能以岗位身份登录编辑。

发布后升级 Skill 不会把旧 Agent 改为新版。示例中 v2 修正交接格式，仍绑定 v1 的 Agent 继续按 v1 解释。重新选择 v2、试跑并发布后才切换。停用、收回授权以及跨空间引用失效会在解析时另行检查。跨空间安装的具体差别见[资源广场与分发](../16-资源广场与分发/README.md)。

**跨空间的生效条件。** 草稿发现、候选试用、正式绑定、受控运行、读取原件、复制与导出各有依据。来源授权必须覆盖目标版本、允许文件、实际用途和最终人群。本地接收不能扩展上限。候选授权到期不转成正式许可。来源撤回时按原边阻断未发和未交付，必要依赖失效即停相关能力。不可披露的规则应在受控端执行。独立副本按可携带清单另立归属及许可，保留来源与后续处置义务。

**两个版本的差异。** 先对左右两份分别检查可查看的文件名、路径、正文及附件。无权的一侧不提供补丁、原文片段、受限名称或可推断内容的统计。仅有受控引用不能从对比、另存、历史恢复、导出或模板安装得到副本。撤授权后清理预览，核对[交付方式](../16-资源广场与分发/README.md#共享引用复制与任务委托)与[引用和复制对照](../../../../task/03-agent-versions-and-sharing.md)。

## 05 可复用的业务依赖

技能包通过 `MIRA-REQUIREMENTS.json` 声明[业务能力要求](../../AI辅助创建与能力匹配.md#skills)。无依赖也要显式确认空清单。未确认项可存草稿。发布须检查词表版本、动作与读写性质、业务对象、粒度、范围、时效、字段单位、来源限制及依赖顺序。冲突或循环须先修正。依赖指明业务口径和所需输入，具体服务版本由每份 Agent 候选分别固化。文件中的自然语言不能替代受信依赖声明或授予操作权限。

查重与建议只处理已授权的输入。原件、复制件与仅引用项分别判断。新增文件、改写、重命名与删除形成一次可比较的提案。核对路径、文件类型、总量、主文件、引用完整性和原稿修订与摘要后原子保存。服务端按勾选项重建整包，再检查引用和依赖。仅引用的技能不能作为可改写原件。失权、未知路径、旧修订或失败均不得留下半套文件。AI 产物未经核验不能执行，不能暗加命令或外部访问。

### 实现入口

- [技能编辑器](../../../../apps/web/src/modules/resources/skills/pages/platform/index.vue)　`apps/web/src/modules/resources/skills/pages/platform/index.vue`
- [依赖编辑](../../../../apps/web/src/modules/resources/skills/components/RequirementEditor/index.vue)　`apps/web/src/modules/resources/skills/components/RequirementEditor/index.vue`
- [逐文件差异](../../../../apps/web/src/modules/resources/skills/components/SkillProposal/index.vue)　`apps/web/src/modules/resources/skills/components/SkillProposal/index.vue`
- [文件树](../../../../packages/domain/src/skill-files.ts)　`packages/domain/src/skill-files.ts`
- [相对链接](../../../../packages/domain/src/skill-links.ts)　`packages/domain/src/skill-links.ts`
- [文件与依赖契约](../../../../packages/contracts/src/skills.ts)　`packages/contracts/src/skills.ts`
- [Java 依赖核验](../../../../apps/api-java/src/main/java/io/mira/platform/assets/SkillRequirements.java)　`apps/api-java/src/main/java/io/mira/platform/assets/SkillRequirements.java`
- [共享依赖核验](../../../../packages/domain/src/skill-requirements.ts)　`packages/domain/src/skill-requirements.ts`
- [Java 采纳](../../../../apps/api-java/src/main/java/io/mira/platform/creation/SkillProposal.java)　`apps/api-java/src/main/java/io/mira/platform/creation/SkillProposal.java`
- [Hono 采纳](../../../../apps/api-hono/src/modules/creation/skill.ts)　`apps/api-hono/src/modules/creation/skill.ts`
- [Java 文件包](../../../../apps/api-java/src/main/java/io/mira/platform/assets/SkillPackage.java)　`apps/api-java/src/main/java/io/mira/platform/assets/SkillPackage.java`
- [Hono 文件包](../../../../apps/api-hono/src/modules/content/skill-package.ts)　`apps/api-hono/src/modules/content/skill-package.ts`
- [保存与发布](../../../../apps/api-java/src/main/java/io/mira/platform/content/Content.java)　`apps/api-java/src/main/java/io/mira/platform/content/Content.java`
- [Hono 内容命令](../../../../apps/api-hono/src/modules/content/content.ts)　`apps/api-hono/src/modules/content/content.ts`
- [资产回归](../../../../tests/platform/db03-assets.test.mjs)　`tests/platform/db03-assets.test.mjs`

---

上一章　[04 Agent与Soul](../04-Agent与Soul/README.md)　·　[本卷目录](../README.md)　·　下一章　[06 MCP服务与工具](../06-MCP服务与工具/README.md)
