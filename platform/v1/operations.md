# 本机安装离线检查、密封备份与冻结预览

**v1 过渡协议记录 · 仅供版本追溯。** 本文的团队、邀请、应用角色及本地业务审批对应当时实现或旧方案，不是新装要求。现行目标见[企业接入](../../docs/设计/企业接入与管理菜单.md)、[接入契约](../../docs/设计/统一权限系统与接入契约.md)和[专项验收](../../task/01-identity-and-space.md)。 [目标办理流程](../../docs/设计/平台演进方案.md#business)要求企业审批并确认实际结果，旧审批路径只核退役和历史原单。

以下记录 v1 小型 SQLite 隔离验收的[工具](../tools/operations.mjs)、[核对规则](../tools/inspection.mjs)与[进程测试](../../tests/platform/operations.test.mjs)。只允许在合成样本或隔离副本复查历史行为，不接入在线库。当前 DB03 的恢复标准见 [DA16](../../docs/设计/评审稿/数据库验收场景.md#da16)。

## 运行方法

在仓库根目录使用项目支持的 Node.js 版本。下例以已停机安装的完整离线副本为输入。以下仅演示 v1。备份和预览要求事先由密钥保管方提供独立的环境变量 `MIRA_OFFLINE_KEY`，值为 32 字节随机密钥的 64 位小写十六进制。复用安装内容密钥会被拒绝。密钥应与归档分开保存，不要填写在命令行或提交到仓库。

```sh
node platform/tools/operations.mjs inspect /isolated/v1/control.db
node platform/tools/operations.mjs backup /isolated/v1/control.db /isolated/v1-archive
node platform/tools/operations.mjs preview /isolated/v1-archive/backup.mira /isolated/rehearsal
node platform/tools/operations.mjs inspect /isolated/rehearsal/control.db
```

每次生成结果都要求目标目录尚不存在，保留原有文件。检查成功退出码为 0，标准输出是一份 JSON。出现检查失败时退出码为 1，标准错误只给稳定错误码。**所有结果的 `canActivate` 均为 false**。成功代表完成核对，仍需独立见证、最新删除水位、原权威及现权确认。不得按报告自动开服或回放任务。

| 操作 | 产物与判断 |
| --- | --- |
| inspect v1 | 按受信发行目录的清单复核迁移顺序和文件摘要，在内存建参照库比对表、索引、触发器等结构，并核 SQLite 完整性与外键。核安装唯一性、数据库格式、后端标签、迁移摘要、密钥指纹格式、写入代次。只回传安装号摘要，不展示原凭据或行级明细 |
| backup | 仅接受符合当前结构且安装状态为 serving 的离线 v1 副本。将原文件、安装号摘要、后端、写入代次、迁移摘要与源文件摘要一起用 AES-256-GCM 密封，逐次随机生成 12 字节 IV，写出前解密比对。生成 `backup.mira` 与 `report.json`，允许保存含未决动作的现场 |
| preview | 先核归档认证标签、元数据、源摘要和安装结构，在私有临时副本中将唯一安装记录改为 frozen，保留原后端和写入代次，再核对数据。目标目录只写出冻结的 `control.db` 和 `report.json`。两个后端均拒绝接管该库，工具不提供解冻动作 |

## 如何理解风险

- 当前版本尚未安装引擎原生轮次表。`unavailable` 列出 `turns`，避免把未接入误报为零条异常。
- `pending` 按类别计数，包括审批和目录待批、未关闭任务、等待、步骤、委托、未确认发件、处置中的实例和挂载、未结束租约、工作区写权、恢复缺口及未完成的输出。同一任务可能命中多类，不能直接相加当作独立任务数。到期租约也不等于外部动作已停止。
- `totals` 记录控制事实和外部依赖线索，包括文档版本、知识来源、目录屏障、检查点和对象引用。缺少绑定范围、活动文档无匹配版本、停用修订无屏障、工作区缺可用检查点或登记的知识访问后端不符时增加 `CONTROL_FACTS_INCOMPLETE`。此检查不解析内容密钥、不核实外部文件、用户现权或厂商回执。
- `blockers` 记录独立截止点、删除证明、授权与核对缺口。库内代次和摘要不能证明副本可以接管。当前恢复只认本安装的同栈、同方言、同版 DB03 受信备份。

旧版自建资料与索引统计仅为历史工具的诊断输出，无接管、认领、换源或恢复权限。

## 文件与故障边界

输入上限 128 MiB，按单文件处理。工具只读打开原件，拒绝符号链接、多硬链接、读取期间发生变化的文件，以及带 `.writer`、`-journal`、`-wal`、`-shm` 的快照。出现 `OFFLINE_SNAPSHOT_REQUIRED` 时应先核实停机、检查点与一致性副本，禁止手工删锁或丢弃日志绕过。离线检查不能替代持久写入隔离。来源清单、程序和运行环境均应取自可信发行版本。

SQLite 只打开系统临时目录中的私有副本，副本另设写入锁，结束时清理。中途崩溃应先确认进程停止，再清理该次 `mira-inspection-*` 目录。预览库仍含敏感元数据及加密正文，需受限保存。归档只包含 SQLite 文件，不包含独立见证、外接卷、模型、远端索引、外部对象、安装配置或密钥文件。中央数据库与对象存储另走其备份和恢复流程。

## DB03 同安装隔离恢复

DB03 使用[独立工具](../tools/db03-backup.mjs)和[有序清单](migrations/db03/manifest.json)。本节只在本机隔离安装演练，验收入口为[恢复进程测试](../../tests/platform/db03-governance-recovery.test.mjs)。控制库、独立见证和原有业务密钥都要保留。密封包只含控制库及其安装信息，无法代替见证库、外部原件或网关、节点各自的对账记录。

### 停机与准备

原安装应已启用 `governance` 及其全部前置能力，初装时已配置独立恢复日志密钥。停止控制面与写入作业，核清网关和节点在途动作。保留 SQLite 现场，发现 `.writer`、`-journal`、`-wal` 或 `-shm` 时先确认写者、检查点和一致性，禁止删锁或丢弃日志绕过。每个输入文件限 512 MiB，密封包包含编码开销，应预留空间。

| 环境变量 | 来源和用途 |
| --- | --- |
| `MIRA_DB03_INSTALLATION`、`MIRA_DB03_BACKEND` | 与原安装号、后端严格一致，显式指定 `java` 或 `hono`。仅支持 SQLite |
| `MIRA_DB03_CONTROL_KEY`、`MIRA_DB03_JOURNAL_KEY` | 分别注入原安装中 `keyEnv` 指向的密钥和原恢复日志密钥 |
| `MIRA_DB03_BACKUP_KEY`、`MIRA_DB03_APPROVAL_KEY` | 密封与申请使用备份密钥，审批、恢复和放行另用独立批准密钥。四把密钥互异，分别为 64 位小写十六进制值，不写在命令行或归档内 |
| `MIRA_DB03_OPERATOR` | 申请时记录申请人编号。审批改用另一位操作人编号，恢复和放行沿用审批人。演练中使用合成账号，两人分工由操作流程保证 |

### 按阶段复核

在仓库根目录用受信发行版本执行。以下四个路径参数依次指向已停机的控制库、同安装独立见证、密封包文件和单次演练的隔离目录。密封前归档文件须不存在，申请前隔离目录须不存在。命令成功回 JSON，失败退出码为 1 并输出错误码。

```sh
node platform/tools/db03-manifest.mjs
node platform/tools/db03-backup.mjs inspect "$CONTROL" "$WITNESS" "$ARCHIVE" "$REVIEW"
node platform/tools/db03-backup.mjs seal    "$CONTROL" "$WITNESS" "$ARCHIVE" "$REVIEW"
node platform/tools/db03-backup.mjs preview "$CONTROL" "$WITNESS" "$ARCHIVE" "$REVIEW"
```

`preview` 在私有临时副本核对安装、迁移和保全、备份证明，按最新独立截止追齐撤权和删除等变更。核对 `recoveryPoint`、`replayed` 和 `pending`。同一任务可能命中多种未决责任，`pendingDelegations` 已包含在 `pending` 内。即使父子席位都已释放，也要核对等待补件的委托。预览不接管写入，不向网关发件。

申请人核对预览后执行 `request`。审批人独立核对同一归档、原库、见证截止和隔离目录后，依次执行 `approve`、`restore`。每步使用相同的四个路径参数。申请有效期 10 分钟，范围变化或逾期后保留旧证据，使用新目录重新申请。

```sh
node platform/tools/db03-backup.mjs request "$CONTROL" "$WITNESS" "$ARCHIVE" "$REVIEW"
# 切换至独立审批人的受控环境后再继续
node platform/tools/db03-backup.mjs approve "$CONTROL" "$WITNESS" "$ARCHIVE" "$REVIEW"
node platform/tools/db03-backup.mjs restore "$CONTROL" "$WITNESS" "$ARCHIVE" "$REVIEW"
```

隔离目录保留 `request.json`、`approval.json`、`restored.json` 和冻结的 `control.sqlite`。恢复时吊销旧会话并清空未完成登录。未决动作先按原号核准，禁止自动重发。实际任务和出站结果、外部对象、业务余额、保全与撤权均需复核。

**仅演练安装可放行。** 确认原写者停机、预览未决数为零、冻结副本未改变、独立见证与副本均为 SQLite 回滚日志模式后，审批人另行设置 `MIRA_DB03_CONFIRM_REHEARSAL=isolated-rehearsal`，将上述动作换为 `release`。成功会推进见证代次，使旧库失去写入资格。即使双方业务记录仍然相同，旧库也不能再作为 `inspect` 或 `seal` 的当前来源。后续仅以同一后端打开隔离库，`MIRA_PLATFORM_DB` 指向隔离目录的 `control.sqlite`，`MIRA_DB03_WITNESS_DB` 仍指向原独立见证。失败时保持冻结，保留现场核对。

### 演练归档的保全和退役

`seal` 将副本号与内容摘要登记到独立见证。`preview` 返回 `copyId`、`holds` 及未决责任。重复密封、复制文件和更换路径都不能解除保全。见证中缺登记、版本断档或已退役的归档拒绝恢复。下列动作只针对本机演练的指定归档，不处理外部备份或在用库。

按本节准备路径和操作者 `MIRA_DB03_OPERATOR`。对同一副本可分别按 `legal`、`billing`、`dispute`、`investigation` 保全。记录每次返回的 `holdId`。解除时由另一操作者提供独立的 `MIRA_DB03_APPROVAL_KEY`，按原号逐个解除。保留其他原因的限制。

```sh
node platform/tools/db03-backup.mjs hold "$CONTROL" "$WITNESS" "$ARCHIVE" "$REVIEW" legal
# 由独立复核人核准对应事项后执行
node platform/tools/db03-backup.mjs lift "$CONTROL" "$WITNESS" "$ARCHIVE" "$REVIEW" "$HOLD_ID"
```

退役前停写并重核未决业务、费用、授权、保全与恢复申请。用不同文件名密封一个独立登记的替代副本 `$REPLACEMENT`，它必须与当前库逐字节相同且不早于原归档。保留旧文件，用未使用过的 `$REVIEW` 目录提出申请。复核人须在 10 分钟内按相同路径、见证进度和内容复核。有效恢复申请、在途任务或其他未决责任会阻止退役。

```sh
node platform/tools/db03-backup.mjs retire-request "$CONTROL" "$WITNESS" "$ARCHIVE" "$REVIEW" "$REPLACEMENT"
```

**下一步会删除指定旧归档。** 复核人独立设置操作者、审批密钥和 `MIRA_DB03_CONFIRM_REHEARSAL=isolated-rehearsal`，确认保留的替代副本可用后，使用上述原参数将 `retire-request` 换成 `retire`。工具先记录不可逆的退役事实，再移除旧路径。中断后即使还有残留文件，也不能再用它恢复，留存原审批记录和现场供核对。详见[恢复与退役用例](../../tests/platform/db03-governance-recovery.test.mjs)。
