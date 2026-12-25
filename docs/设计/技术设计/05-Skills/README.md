# 05　Skills

[系统设计总入口](../../README.md)　/　[本卷目录](../README.md)　/　上一章 [04 Agent与Soul](../04-Agent与Soul/README.md)　/　下一章 [06 MCP服务与工具](../06-MCP服务与工具/README.md)　/　交互对应 [03 Skills文件编辑](../../交互设计/03-Skills文件编辑/README.md)

**企业接入目标（待实施）。** 按个人或空间区分草稿和文件。跨空间可授权封装执行、受控引用或经明确许可交付副本。单纯运行不授予下载源码、转授、编辑和导出。旧团队实现仅作历史审核证据，不属于当前产品。

**Skill 是有目录结构、有版本、有使用范围的一组文件。** 主文件说明什么时候使用、怎样处理问题。其他文件可以是示范文本、表格、图片、脚本、配置或二进制材料。元数据投影、可恢复的原始文件和送入推理的内容按三种粒度处理。

## 01　交接复核的文件结构

![交接复核的文件结构](01-交接复核的文件结构.svg)

### 以项目中的交接复核为例

| 包内路径 | 在文件区能做什么 | Agent 实际会得到什么 |
| --- | --- | --- |
| `SKILL.md` | 查看描述和指令，编辑表单或原始 Markdown 与头部元数据 | 读取解析出的技能说明和正文，按版本进入运行上下文 |
| `references/交接示例.md` | 预览、修改例子，检查相对引用 | 属于可传入的参考资料。示例里的人员和时间仅用于说明格式 |
| `assets/forms/shift.json` | 查看、编辑、替换或随包导出表单结构 | 属于配套文件。多级路径与 JSON 格式均不在运行参考清单内 |
| `scripts/check_handoff.py` | 查看代码、修改文本、替换或下载 | 仅作为源码保存。不会运行，不会注册为工具或随技能发送给模型 |

文件以包内相对路径标识，目录由路径层级推导。文本可预览或编辑，Markdown 和表格有适配的展示方式。识别出的 PNG、JPEG、GIF、WebP 可预览，其他二进制资源显示大小和最多前 96 字节。不能把二进制内容强行当成文本保存。单文件下载和整包导出还要检查导出权。

### 文件引用如何工作

正文中的包内相对链接可切换到目标文件。解析路径时忽略查询和锚点，按当前文件目录解析相对层级。外部网址、绝对路径和超出包根的路径不会作为本地文件打开。检查主文件的悬空引用时跳过代码围栏、行内代码和缩进代码。重命名或删除文件后需检查正文链接。引用脚本只提供定位，不代表调用。

## 02　从需求到可用版本

![从需求到可用版本](02-从需求到可用版本.svg)

### 作者输入与版本提交

- 手动输入的 `SKILL.md` 使用 YAML 头部，`name` 对应目录标识，`description` 对应用途。文件层对路径、同名冲突、类型、大小和包内引用独立校验。
- 辅助生成仅使用本次需求，返回候选文件列表。采纳前保留原始工作副本。生成与持久化是两个动作。
- 主文件和 ZIP 走浏览器端的解析路径。先识别唯一根目录，再收集其下合法文件。外部技能源和获准的上游 MCP 各有来源与导入凭据。
- `skillDrafts` 按用户和团队保存工作副本。`skill.save` 还要复核编辑权和来源基线。发布完成后，Agent 需明确引用新版本。已有配置仍按自己的版本读取。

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
| 个人草稿 | 旧实现同一人每个团队最多 64 份。摘要和正文分开 | 列表按时间从新到旧，仅打开时加载本人内容。覆盖和删除要带原修改时间 |
| 版本材料 | 主文件原文、解析结果、参考资料、配套文件名、大小、编码和 SHA-256 | 按版本和动作读取原件。运行上下文去除主文件原文副本和静态文件清单，避免重复或引入脚本 |

主文件与配套文件都受输入校验。草稿保存会检查疑似访问凭据。发布时还要检查空间权限、来源、基础版本和草稿修订。成功消费草稿与写入版本在同一次变更里完成。若另一窗口先保存，较旧窗口会收到冲突，需要重新打开核对。

## 04　草稿并发与版本发布

![草稿并发与版本发布](04-草稿并发与版本发布.svg)

### 共享范围与六种管理权

个人技能可在草稿阶段使用。发布给其他人前须改为合适的共享范围或解除绑定。空间技能由获准维护者编辑，分享另核资源授权。专属技能须指明消费 Agent 的确切版本或获准岗位及其固定版本，管理权另按人分配。

`read` 可以看原件，`edit` 可以维护，`bind` 可以在 Agent 中选择，`publish` 参与检查含该技能的 Agent 能否上线，`export` 决定能否带走原件，`grant` 决定能否分授。专属技能的编辑、导出或转授权要求同时具备阅读权。岗位只通过获准的任务使用方法，不能以岗位身份登录编辑。

发布后升级 Skill 不会把旧 Agent 改为新版。示例中 v2 修正交接格式，仍绑定 v1 的 Agent 继续按 v1 解释。重新选择 v2、试跑并发布后才切换。停用、收回授权以及跨空间引用失效会在解析时另行检查。跨空间安装的具体差别见[资源广场与分发](../16-资源广场与分发/README.md)。

**跨空间的生效条件。** 草稿发现、候选试用、正式绑定、受控运行、读取原件、复制与导出各有依据。来源授权必须覆盖目标版本、允许文件、实际用途和最终人群。本地接收不能扩展上限。候选授权到期不转成正式许可。来源撤回时按原边阻断未发和未交付，必要依赖失效即停相关能力。不可披露的规则应在受控端执行。独立副本按可携带清单另立归属及许可，保留来源与后续处置义务。

**两个版本的差异。** 先对左右两份分别检查可查看的文件名、路径、正文及附件。无权的一侧不提供补丁、原文片段、受限名称或可推断内容的统计。仅有受控引用不能从对比、另存、历史恢复、导出或模板安装得到副本。撤授权后清理预览，核对[交付方式](../16-资源广场与分发/README.md#delivery)与[引用和复制对照](../../../../task/03-agent-versions-and-sharing.md)。

### 实现入口

- [可打开的交接示例](../../../../examples/shift-audit/SKILL.md)　`examples/shift-audit/SKILL.md`
- [文件树](../../../../apps/web/src/modules/resources/skills/components/SkillFileTree/index.vue)　`apps/web/src/modules/resources/skills/components/SkillFileTree/index.vue`
- [右侧文件区](../../../../apps/web/src/modules/resources/skills/components/SkillFiles/index.vue)　`apps/web/src/modules/resources/skills/components/SkillFiles/index.vue`
- [生成与采纳](../../../../apps/web/src/modules/resources/skills/components/SkillComposer/index.vue)　`apps/web/src/modules/resources/skills/components/SkillComposer/index.vue`
- [ZIP 导入导出](../../../../apps/web/src/modules/resources/skills/skillPackage.ts)　`apps/web/src/modules/resources/skills/skillPackage.ts`
- [文件规则](../../../../packages/domain/src/skill-files.ts)　`packages/domain/src/skill-files.ts`
- [相对链接](../../../../packages/domain/src/skill-links.ts)　`packages/domain/src/skill-links.ts`
- [六种管理权](../../../../packages/domain/src/skill-access.ts)　`packages/domain/src/skill-access.ts`
- [个人草稿](../../../../apps/api/src/modules/skills/drafts.ts)　`apps/api/src/modules/skills/drafts.ts`
- [文件存取](../../../../apps/api/src/modules/skills/package-files.ts)　`apps/api/src/modules/skills/package-files.ts`
- [资源维护](../../../../apps/api/src/modules/skills/skill-management.ts)　`apps/api/src/modules/skills/skill-management.ts`

---

上一章　[04 Agent与Soul](../04-Agent与Soul/README.md)　·　[本卷目录](../README.md)　·　下一章　[06 MCP服务与工具](../06-MCP服务与工具/README.md)
