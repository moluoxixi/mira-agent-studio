# DB03 备份、审批与恢复

## DB03 同安装隔离恢复

DB03 使用[独立工具](../../tools/database/db03-backup.mjs)和[有序清单](manifest.json)。本节只在本机隔离安装演练，验收入口为[恢复进程测试](../../tests/platform/db03-governance-recovery.test.mjs)。控制库、独立见证和原有业务密钥都要保留。密封包只含控制库及其安装信息，无法代替见证库、外部原件或网关、节点各自的对账记录。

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
node tools/database/db03-manifest.mjs
node tools/database/db03-backup.mjs inspect "$CONTROL" "$WITNESS" "$ARCHIVE" "$REVIEW"
node tools/database/db03-backup.mjs seal    "$CONTROL" "$WITNESS" "$ARCHIVE" "$REVIEW"
node tools/database/db03-backup.mjs preview "$CONTROL" "$WITNESS" "$ARCHIVE" "$REVIEW"
```

`preview` 在私有临时副本核对安装、迁移和保全、备份证明，按最新独立截止追齐撤权和删除等变更。核对 `recoveryPoint`、`replayed` 和 `pending`。同一任务可能命中多种未决责任，`pendingDelegations` 已包含在 `pending` 内。即使父子席位都已释放，也要核对等待补件的委托。预览不接管写入，不向网关发件。

申请人核对预览后执行 `request`。审批人独立核对同一归档、原库、见证截止和隔离目录后，依次执行 `approve`、`restore`。每步使用相同的四个路径参数。申请有效期 10 分钟，范围变化或逾期后保留旧证据，使用新目录重新申请。

```sh
node tools/database/db03-backup.mjs request "$CONTROL" "$WITNESS" "$ARCHIVE" "$REVIEW"
# 切换至独立审批人的受控环境后再继续
node tools/database/db03-backup.mjs approve "$CONTROL" "$WITNESS" "$ARCHIVE" "$REVIEW"
node tools/database/db03-backup.mjs restore "$CONTROL" "$WITNESS" "$ARCHIVE" "$REVIEW"
```

隔离目录保留 `request.json`、`approval.json`、`restored.json` 和冻结的 `control.sqlite`。恢复时吊销旧会话并清空未完成登录。未决动作先按原号核准，禁止自动重发。实际任务和出站结果、外部对象、业务余额、保全与撤权均需复核。

**仅演练安装可放行。** 确认原写者停机、预览未决数为零、冻结副本未改变、独立见证与副本均为 SQLite 回滚日志模式后，审批人另行设置 `MIRA_DB03_CONFIRM_REHEARSAL=isolated-rehearsal`，将上述动作换为 `release`。成功会推进见证代次，使旧库失去写入资格。即使双方业务记录仍然相同，旧库也不能再作为 `inspect` 或 `seal` 的当前来源。后续仅以同一后端打开隔离库，`MIRA_PLATFORM_DB` 指向隔离目录的 `control.sqlite`，`MIRA_DB03_WITNESS_DB` 仍指向原独立见证。失败时保持冻结，保留现场核对。

### 演练归档的保全和退役

`seal` 将副本号与内容摘要登记到独立见证。`preview` 返回 `copyId`、`holds` 及未决责任。重复密封、复制文件和更换路径都不能解除保全。见证中缺登记、版本断档或已退役的归档拒绝恢复。下列动作只针对本机演练的指定归档，不处理外部备份或在用库。

按本节准备路径和操作者 `MIRA_DB03_OPERATOR`。对同一副本可分别按 `legal`、`billing`、`dispute`、`investigation` 保全。记录每次返回的 `holdId`。解除时由另一操作者提供独立的 `MIRA_DB03_APPROVAL_KEY`，按原号逐个解除。保留其他原因的限制。

```sh
node tools/database/db03-backup.mjs hold "$CONTROL" "$WITNESS" "$ARCHIVE" "$REVIEW" legal
# 由独立复核人核准对应事项后执行
node tools/database/db03-backup.mjs lift "$CONTROL" "$WITNESS" "$ARCHIVE" "$REVIEW" "$HOLD_ID"
```

退役前停写并重核未决业务、费用、授权、保全与恢复申请。用不同文件名密封一个独立登记的替代副本 `$REPLACEMENT`，它必须与当前库逐字节相同且不早于原归档。保留旧文件，用未使用过的 `$REVIEW` 目录提出申请。复核人须在 10 分钟内按相同路径、见证进度和内容复核。有效恢复申请、在途任务或其他未决责任会阻止退役。

```sh
node tools/database/db03-backup.mjs retire-request "$CONTROL" "$WITNESS" "$ARCHIVE" "$REVIEW" "$REPLACEMENT"
```

**下一步会删除指定旧归档。** 复核人独立设置操作者、审批密钥和 `MIRA_DB03_CONFIRM_REHEARSAL=isolated-rehearsal`，确认保留的替代副本可用后，使用上述原参数将 `retire-request` 换成 `retire`。工具先记录不可逆的退役事实，再移除旧路径。中断后即使还有残留文件，也不能再用它恢复，留存原审批记录和现场供核对。详见[恢复与退役用例](../../tests/platform/db03-governance-recovery.test.mjs)。
