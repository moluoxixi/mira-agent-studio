import { resolve } from 'node:path'
import { lstatSync } from 'node:fs'
import { restoreData } from '../apps/api/src/infrastructure/storage/backup.ts'
import { AppError, check } from '@mira/runner/guards'
import { backupCli } from '../apps/api/src/modules/recovery/public.ts'
import { DatabaseSync } from 'node:sqlite'

process.umask(0o077)
const [mode, source, target] = process.argv.slice(2)
try {
  check(
    !Object.entries(process.env).some(
      ([k, v]) => (k.startsWith('MIRA_PG_') || k.startsWith('MIRA_S3_')) && v,
    ),
    '本命令仅处理本机 SQLite 数据。使用中心存储时，请使用中心备份与恢复命令。',
  )
  if (mode === 'backup') {
    const file = resolve(process.env.MIRA_DATA_DIR || '.data', 'mira.sqlite')
    check(lstatSync(file).isFile(), '未找到本机数据文件')
    // Do not boot a second Store or purge sessions in the live database.
    const db = new DatabaseSync(file)
    try {
      db.exec('PRAGMA busy_timeout=5000')
      check(
        db.prepare("SELECT 1 FROM sqlite_schema WHERE type='table' AND name='recoverySettings'").get(),
        '请先用当前版本初始化恢复记录，再进行备份',
      )
      const receipt = await backupCli({ db })
      check(receipt.outcome.ok, receipt.outcome.message)
      console.log(
        '本机快照已登记，完整性校验通过。到期时间',
        new Date(receipt.outcome.expires!).toISOString(),
      )
      console.log(receipt.location)
      console.log('请在受保护介质单独保管最新删除记录、原连接密钥与环境配置。')
    } finally {
      db.close()
    }
  } else {
    check(
      mode === 'restore' && source && target,
      '用法为 npm run restore -- 快照目录 新的数据目录。请指定尚不存在的目标目录。',
    )
    const result = await restoreData(resolve(source), resolve(target))
    console.log(
      '已恢复到新目录，原目录未修改。原登录会话和邀请码已失效，待执行任务均暂停。团队和本人须重新授权消息接收。',
    )
    console.log(result.dir)
    if (result.requiresKey) console.log('含加密连接。请另行恢复原 connectors.key 或使用原 MIRA_MASTER_KEY。')
    console.log(
      '暂勿上线。先按 docs/设计/技术设计/20-部署与恢复/README.md 核对授权、删除记录、待办及外部回执，避免重复执行。',
    )
  }
} catch (e) {
  console.error(e instanceof AppError ? e.message : '处理失败，请检查源文件、密钥、目录权限及目标是否已存在')
  process.exitCode = 1
}
