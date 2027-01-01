# DB03 对象化操作清单

从[操作清单](操作清单.csv)按原操作名、批次或调用位置查找。与 Git 基线 `3bd0f345f7f72c2959a9e17466abcacb6d77cc1d` 对照，原 666 个定义中，634 个执行计划相同，21 个调整，11 个移除。新增 103 个，现行共 758 个。原 38 个有序迁移的字节摘要均保留，现有 54 个。T50 的试点只计入 T52。

| 批次 | 基线 | 等计划 | 调整 | 删除 | 新增 | 现行 |
|---|---:|---:|---:|---:|---:|---:|
| T51 安装、身份与空间 | 96 | 92 | 1 | 3 | 0 | 93 |
| T52 资源与发布 | 142 | 128 | 12 | 2 | 13 | 153 |
| T53 任务与运行 | 169 | 165 | 2 | 2 | 3 | 170 |
| T54 企业原单、岗位与预算 | 139 | 136 | 2 | 1 | 4 | 142 |
| T55 治理与创作 | 120 | 113 | 4 | 3 | 3 | 120 |
| T57 接入、T60 能力、T62 索引 | 0 | 0 | 0 | 0 | 4 + 8 + 29 | 41 |
| T64 创建、T71 升级、T72 目录治理 | 0 | 0 | 0 | 0 | 16 + 9 + 14 | 39 |
| 合计 | 666 | 634 | 21 | 11 | 103 | 758 |

<a id="scope"></a>

## 使用范围与执行者

742 个操作要求租户参数。下列 16 个安装维护或入口定位操作由[查询编译器](../../../../tools/database/query-objects.ts)限定操作名与表，不能通过空租户切换范围。

| 用途 | 操作 |
|---|---|
| 安装识别、首装和重开 | `installation`、`core.install`、`core.installHono`、`core.reopen` |
| 写入水位和恢复见证 | `access.checkpoint`、`access.cut`、`access.unpublished`、`access.append`、`access.journal`、`access.journalRead` |
| 事件、会话和登录定位 | `delivery.consume`、`identity.attempt`、`identity.session`、`access.session` |
| 安装包与回执占用 | `kb.package`、`runtime.findReceipt` |

`core.install` 只由 Java 首装使用，`core.installHono` 只由 Hono 首装使用。其余 756 项可在两端生产代码中找到依赖者。Java 列按编译产物记录引用具体命令或查询类型的顶层类，类名相对 `io.mira.platform`，按操作去重共 910 处。Hono 列按 TypeScript 声明追踪到 1,136 个生产代码引用位置，路径相对 `apps/api-hono/src`。两端的直接调用者都位于[所属模块](../../../../.agents/rules/data-access.md#ownership)。两列均排除单测，并核对每个操作至少有一端调用。代码引用数不表示运行次数。

<a id="changes"></a>

## 21 处差异与 11 个删除项

| 调整项 | 依据 |
|---|---|
| `grant.visible` | 可按任务的绑定编号缩小候选，保留原租户、空间、接收人和可用性核验 |
| `catalog.list` | 按原顺序分批读取，每批最多 51 条，第 51 条用于判断下一页 |
| `identity.principal` | 取当前授权集合、授权期限和会话期限。远程核权返回后在同一事务重验会话，仅跳过完全相同的刷新写入 |
| `trace.pending` | 按任务号升序分批读取，每次最多 51 个候选。不可见记录不占展示名额，仍用第 51 个可见任务判断是否有下一页 |
| `agent.archive`、`agent.save` | 比较当前头修订，拒绝过时归档与并发追加 |
| `agent.draft`、`agent.get` | 显式声明必要字段，省去调用方已有的范围标识及未使用的时间列 |
| `agent.drafts`、`agent.versions` | 按确定顺序与游标读取，先确定最新修订再过滤归档 |
| `agent.samples`、`agent.evidence` | 读取独立核题信息，采信带有证明号的运行 |
| `kb.interrupted`、`model.interrupted` | 恢复中断任务时显式限定租户 |
| `job.byExecution`、`runtime.findReceipt` | 省去未读的尝试号，回执全局查重只返回占用标志 |
| `budget.holdCall`、`budget.call` | 预留时写入按租户和原号计算的摘要。读取仍只投影原有账目字段，旧查询的 `c.*` 会多读新增列 |
| `trace.sentAttempt` | 同一发送时间只取至多两个不同尝试号。恰好命中一个才标明归属 |
| `recovery.files`、`recovery.intakeFiles` | 按恢复所需的对象标识、用途等字段投影，保持文件与材料权限边界 |

新增 `catalog.byItem` 和 `catalog.totals`，按当前空间的目录范围定位单项和计数。`kb.cites` 将引用及会话绑定一起读取，替代 `kb.chatBasis`，保留独立审计所用的 `kb.cite`。能力检索在 `index.hits` 中筛选种类，用 `capability.batch` 和新增的 `index.vectors` 分批读取事实和向量。

新增 `chat.forJobs`。仅在当前租户、用户和空间的最近 100 条任务中批读会话绑定，按原顺序逐条核验可见性。任务中心保留完整窗口，首页至多展示 6 条，历史对话只返回当前会话。

`access.platformAudit`、`identity.active`、`identity.gap`、`agent.dependencies`、`job.started`、`runtime.connection`、`budget.insert` 已无现行调用者，移除定义和对应生成接口。删除范围限于读写定义，未改写已发布迁移。各批业务断言见[本轮验收](../../本轮本地验收.md#cases)。

<a id="origin"></a>

## 一笔告警如何找到原单

移除 `trace.origins`、`trace.toolOwners`、`trace.candidateJobs`。治理模块不再把整个租户的费用原号读入内存，也不逐个任务查业务步骤、委派和引用。以下六个查询替代原先的三处全量读取。

- `trace.charge` 按租户和原号查待收回执，按租户和摘要查费用告警，再核摘要和预留时间。查不到依据时不猜测归属。新增[费用索引](../../../../spec/control/domains/budget/004.sql)与费用预留同事务生效。历史上没有摘要的记录保留原账，不补造关联。
- `enterprise.billedCall` 和 `trace.toolOwner` 只认已消费的原单、同一调用号和任务号。`collab.traceOwners` 按委派号或子运行号找内部委派，核对运行实例、任务和原尝试。遇到歧义就不附加归属。
- `kb.traceJobs` 用[引用索引](../../../../spec/control/domains/knowledge/002.sql)从已完成的知识访问出发。按任务号去重翻页，每页最多 50 个。`trace.citationOwners` 从本页候选出发，按租户与任务主键定位，再核对使用人和空间。跨页出现第二个匹配任务时不指定归属。可选模块只在安装后参与，治理模块可独立于这些模块启动。

| 单笔费用，计入账目定位 | 改前 10 / 100 / 1,000 个任务 | 改后 10 / 100 / 1,000 / 12,000 个任务 |
|---|---|---|
| 企业回执或委派未命中 | 13 / 103 / 1,003 | 2 / 2 / 2 / 2 |
| 知识引用未命中 | 23 / 203 / 2,003 | 2 / 2 / 2 / 2 |
| 知识引用唯一命中 | 23 / 203 / 2,003 | 3 / 3 / 3 / 3 |

表中为 [Hono 归属判断](../../../../apps/api-hono/src/modules/governance/origins.ts)的仓储读次数。合成内存库使用正式表、索引、查询与绑定，仅构造相关行。单笔引用确有两页候选时读 5 次，分别核对第 50、51 项及跨页多任务。耗时原样保存，不据此推算整次巡检耗时。实测与复跑工具在 `~/workspace/Mira-验收/本地工程检查-20261228/追溯/`。用[委派](../../../../tests/platform/db03-collab.test.mjs)与[费用告警](../../../../tests/platform/db03-governance.test.mjs)在 [Java](../../../../apps/api-java/src/main/java/io/mira/platform/governance/GovernanceOrigins.java) 和 Hono 独立安装，核对来源撤权、共用引用、重复告警、原单与重开。

<a id="catalog-page"></a>

## 存量目录如何回填

上架和投放分别按租户、状态和行号取最多 100 条。[上架索引](../../../../spec/control/domains/content/002.sql)只覆盖已批准的条目，[投放索引](../../../../spec/control/domains/release/006.sql)只覆盖已生效的授权。分页查询沿用单条读取的授权关联与策略判断，发现目标或策略错配时回滚该页。已过期的上架条目直接跳过。

[Java](../../../../apps/api-java/src/main/java/io/mira/platform/capabilities/CapabilityEvents.java)和 [Hono](../../../../apps/api-hono/src/modules/capabilities/events.ts)按本页能力标识调用 `capability.batch`，再按原顺序处理。存量来源可创建尚不存在的能力，增量事件和索引修复仍要求原能力存在。查询、回执、变更事件和推进水位沿用原事务。批量读取没有取消逐条校验或写入。

在本机分别用两个后端创建 3 条上架和 3 条部署记录。重置测试库单个来源的回填水位，再与已完成回填的相同搜索比较。两端的 6 条可见结果均保持一致。计数包括水位和事务相关语句，不等于网络请求数或耗时。

| 单次搜索中的数据库语句 | 首次合并 | 复核后 |
|---|---:|---:|
| 首次检索 | 361 | 328 |
| 已完成回填 | 165 | 165 |
| 单独重扫 3 条上架的增量 | 11 | 6 |
| 单独重扫 3 条部署的增量 | 14 | 6 |

[存量用例](../../../../tests/platform/db03-catalog.test.mjs)另从尚未启用目录的安装开始，验证回填结果、重复扫描不重发事件、旧能力不复活及错配回滚。

[执行计划用例](../../../../tests/architecture/query-objects.test.ts)检查两条分页语句无需临时排序，批读使用租户与能力标识的复合主键。完整复核脚本在 `~/workspace/Mira-验收/远端复核-20261228/db03/plans.py`。内存库为两个租户各构造 12,000 个相同标识，核对空集、单项、3 项、100 项、重复项和不存在项。

另用这两个租户各建 202 条上架和 202 条投放。每组中间有一条撤回或停用，剩余条目按 100、100、1 分页。804 条逐项与单条查询对照，标题归属、授权匹配和版本摘要一致。4 条错配分别位于第二页或末页，均被识别。此项仅检查查询，业务回滚另由双端用例验证。

<a id="catalog-reopen"></a>

## 十万项目录重开

[Java](../../../../apps/api-java/src/main/java/io/mira/platform/core/Migrations.java) 与 [Hono](../../../../apps/api-hono/src/modules/core/migrations.ts) 每次建连设 `PRAGMA cache_size=-32768`。依照 [SQLite 页缓存说明](https://www.sqlite.org/pragma.html#pragma_cache_size)，负数单位为 KiB，当前连接的默认页缓存按需分配，32 MiB 是建议值。进程还有其他内存开销。保留完整外键检查、`trusted_schema=OFF` 和 30 秒测试启动时限。

一次十万项评测在首个冷启动超时。单独建库复现，索引就绪后有 94,000 份文档、65,650 份向量。对 1,363,349,504 字节的同一副本只读运行完整外键检查。SQLite 命令行 3.51.0 六档均为 23,380,004 步，页写入均为 0。32 MiB 较原设置减少 85.75% 的页缓存未命中。增至 64 MiB 还可减少 32,378 次，代价是每连接的建议值翻倍。

| 页缓存建议值（KiB） | 2,000 | 8,192 | 16,384 | 24,576 | 32,768 | 65,536 |
|---|---:|---:|---:|---:|---:|---:|
| 未命中次数 | 1,574,397 | 976,863 | 535,614 | 305,122 | 224,401 | 192,023 |

另用实际驱动测量同一副本，原设置在序列首尾各一次。Java 驱动内的 SQLite 3.54.1 原值为 40.90、43.84 秒，32 MiB 为 22.58、18.07 秒。Node 内置 3.53.1 的原值为 81.18、29.72 秒，32 MiB 为 22.13、14.97 秒。这里只计外键检查，耗时受同机负载和文件缓存影响。服务冷启动由[能力评测](../../本轮本地验收.md#merge-review)另计。[断引用用例](../../../../tests/platform/db03-catalog.test.mjs)在离线副本构造只有另一租户才有对应文档的倒排项，开库须失败且写入代次不变。移除损坏项后重开，原有检索结果保持一致。

## 核对方法

1. 读取基线和当前[迁移清单](../../../../spec/control/manifest.json)，逐文件比对摘要。在 SQLite 3.51.0 内存库按同一份现行结构编译新旧语句。等计划表示两次 `EXPLAIN` 的指令行一致，不能单凭指令认定权限边界或并发行为正确。
2. 从各域 `queries.json` 经[仓储生成器](../../../../tools/database/db03-repositories.mjs)复核 SQL、参数顺序、类型和结果投影。执行 `node tools/database/db03-manifest.mjs` 和 `npm run test:architecture`，再核[双端业务断言](../../../../tests/platform/)。
3. 用 JDK 21 执行 `mvn -f apps/api-java/pom.xml clean test` 和 `jdeps -q -verbose:class -filter:none apps/api-java/target/classes`，按包内仓储的命令、查询嵌套类型反查调用方。Hono 按 `apps/api-hono/tsconfig.json` 解析方法声明，记录指向 `store.generated.ts` 的调用位置。排除生成物与测试，复核[领域映射](../../../../tools/database/db03-domains.ts)和未使用操作。
4. 2026-12-29 的本地验收包只用于复核原批次的查询定义、执行计划与变更计数。归档脚本对应拆包前的路径和行号，不能用于逐字节核对现行调用者列。
4. 独立服务仓储见 [T56](../../cards/T56-service-repositories.md)。这部分有单独的原始位置、生成方法与驱动清单，未与 DB03 的操作数相加。
