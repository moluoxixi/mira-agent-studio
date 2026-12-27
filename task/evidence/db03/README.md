# DB03 对象化操作清单

从[操作清单](操作清单.csv)按原操作名、批次或调用位置查找。与 Git 基线 `3bd0f345f7f72c2959a9e17466abcacb6d77cc1d` 对照，原 666 个定义中，639 个执行计划相同，17 个调整，10 个移除。新增 97 个，现行共 753 个。原 38 个有序迁移的字节摘要均保留，现有 52 个。T50 的试点只计入 T52。

| 批次 | 基线 | 等计划 | 调整 | 删除 | 新增 | 现行 |
|---|---:|---:|---:|---:|---:|---:|
| T51 安装、身份与空间 | 96 | 93 | 0 | 3 | 0 | 93 |
| T52 资源与发布 | 142 | 131 | 10 | 1 | 10 | 151 |
| T53 任务与运行 | 169 | 165 | 2 | 2 | 2 | 169 |
| T54 企业原单、岗位与预算 | 139 | 136 | 2 | 1 | 4 | 142 |
| T55 治理与创作 | 120 | 114 | 3 | 3 | 3 | 120 |
| T57 接入、T60 能力、T62 索引 | 0 | 0 | 0 | 0 | 4 + 7 + 28 | 39 |
| T64 创建、T71 升级、T72 目录治理 | 0 | 0 | 0 | 0 | 16 + 9 + 14 | 39 |
| 合计 | 666 | 639 | 17 | 10 | 97 | 753 |

<a id="scope"></a>

## 使用范围与执行者

737 个操作要求租户参数。下列 16 个安装维护或入口定位操作由[查询编译器](../../../platform/tools/query-objects.ts)限定操作名与表，不能通过空租户切换范围。

| 用途 | 操作 |
|---|---|
| 安装识别、首装和重开 | `installation`、`core.install`、`core.installHono`、`core.reopen` |
| 写入水位和恢复见证 | `access.checkpoint`、`access.cut`、`access.unpublished`、`access.append`、`access.journal`、`access.journalRead` |
| 事件、会话和登录定位 | `delivery.consume`、`identity.attempt`、`identity.session`、`access.session` |
| 安装包与回执占用 | `kb.package`、`runtime.findReceipt` |

`core.install` 只由 Java 首装使用，`core.installHono` 只由 Hono 首装使用。其余 751 项可在两端生产代码中找到依赖者。Java 列记录编译后引用具体命令或查询类型的外部类，Hono 列按 TypeScript 声明追踪到 1,194 个生产代码引用位置。两列均排除单测，并核对每个操作至少有一端调用。代码引用数不表示运行次数。

<a id="changes"></a>

## 17 处差异与 10 个删除项

| 调整项 | 依据 |
|---|---|
| `agent.archive`、`agent.save` | 比较当前头修订，拒绝过时归档与并发追加 |
| `agent.draft`、`agent.get` | 显式声明必要字段，省去调用方已有的范围标识及未使用的时间列 |
| `agent.drafts`、`agent.versions` | 按确定顺序与游标读取，先确定最新修订再过滤归档 |
| `agent.samples`、`agent.evidence` | 读取独立核题信息，采信带有证明号的运行 |
| `kb.interrupted`、`model.interrupted` | 恢复中断任务时显式限定租户 |
| `job.byExecution`、`runtime.findReceipt` | 省去未读的尝试号，回执全局查重只返回占用标志 |
| `budget.holdCall`、`budget.call` | 预留时写入按租户和原号计算的摘要。读取仍只投影原有账目字段，旧查询的 `c.*` 会多读新增列 |
| `trace.sentAttempt` | 同一发送时间只取至多两个不同尝试号。恰好命中一个才标明归属 |
| `recovery.files`、`recovery.intakeFiles` | 按恢复所需的对象标识、用途等字段投影，保持文件与材料权限边界 |

`access.platformAudit`、`identity.active`、`identity.gap`、`agent.dependencies`、`job.started`、`runtime.connection`、`budget.insert` 已无现行调用者，移除定义和对应生成接口。删除范围限于读写定义，未改写已发布迁移。各批业务断言见[本轮验收](../../本轮本地验收.md#cases)。

<a id="origin"></a>

## 一笔告警如何找到原单

移除 `trace.origins`、`trace.toolOwners`、`trace.candidateJobs`。治理模块不再把整个租户的费用原号读入内存，也不逐个任务查业务步骤、委派和引用。以下六个查询替代原先的三处全量读取。

- `trace.charge` 按租户和原号查待收回执，按租户和摘要查费用告警，再核摘要和预留时间。查不到依据时不猜测归属。新增[费用索引](../../../platform/v1/migrations/db03/budget/004.sql)与费用预留同事务生效。历史上没有摘要的记录保留原账，不补造关联。
- `enterprise.billedCall` 和 `trace.toolOwner` 只认已消费的原单、同一调用号和任务号。`collab.traceOwners` 按委派号或子运行号找内部委派，核对运行实例、任务和原尝试。遇到歧义就不附加归属。
- `kb.traceJobs` 用[引用索引](../../../platform/v1/migrations/db03/knowledge/002.sql)从已完成的知识访问出发。按任务号去重翻页，每页最多 50 个。`trace.citationOwners` 从本页候选出发，按租户与任务主键定位，再核对使用人和空间。跨页出现第二个匹配任务时不指定归属。可选模块只在安装后参与，治理模块可独立于这些模块启动。

| 单笔费用，计入账目定位 | 改前 10 / 100 / 1,000 个任务 | 改后 10 / 100 / 1,000 / 12,000 个任务 |
|---|---|---|
| 企业回执或委派未命中 | 13 / 103 / 1,003 | 2 / 2 / 2 / 2 |
| 知识引用未命中 | 23 / 203 / 2,003 | 2 / 2 / 2 / 2 |
| 知识引用唯一命中 | 23 / 203 / 2,003 | 3 / 3 / 3 / 3 |

表中为 [Hono 归属判断](../../../apps/api-hono/src/modules/governance/origins.ts)的仓储读次数。合成内存库使用正式表、索引、查询与绑定，仅构造相关行。单笔引用确有两页候选时读 5 次，分别核对第 50、51 项及跨页多任务。耗时原样保存，不据此推算整次巡检耗时。实测与复跑工具在 `~/workspace/Mira-验收/本地工程检查-20261228/追溯/`。用[委派](../../../tests/platform/db03-collab.test.mjs)与[费用告警](../../../tests/platform/db03-governance.test.mjs)在 [Java](../../../apps/api-java/src/main/java/io/mira/platform/Db03GovernanceOrigins.java) 和 Hono 独立安装，核对来源撤权、共用引用、重复告警、原单与重开。

## 核对方法

1. 读取基线和当前[迁移清单](../../../platform/v1/migrations/db03/manifest.json)，逐文件比对摘要。在 SQLite 3.53.1 内存库按同一份现行结构编译新旧语句。等计划表示两次 `EXPLAIN` 的指令行一致，不能单凭指令认定权限边界或并发行为正确。
2. 从各域 `queries.json` 经[仓储生成器](../../../platform/tools/db03-repositories.mjs)复核 SQL、参数顺序、类型和结果投影。执行 `node platform/tools/db03-manifest.mjs` 和 `npm run test:architecture`，再核[双端业务断言](../../../tests/platform/)。
3. 用 JDK 21 执行 `mvn -f apps/api-java/pom.xml clean test`，从仓库根执行 `python3 -B "$HOME/workspace/Mira-验收/本地工程检查-20261228/db03/check.py"`。脚本读取本地 Git 对象和编译结果，默认逐字节核对 CSV。复查脚本随本地验收包交付。
4. 独立服务与保留的 TypeScript 业务模块见 [T56](../../cards/T56-service-repositories.md)。这部分有单独的原始位置、生成方法与驱动清单，未与 DB03 的操作数相加。
