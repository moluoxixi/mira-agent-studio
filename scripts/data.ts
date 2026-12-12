import { resolve } from 'node:path'
import { backupData, restoreData } from '../server/backup.ts'
process.umask(0o077)
const [mode, source, target] = process.argv.slice(2)
try {
  if (
    Object.entries(process.env).some(([k, v]) => (k.startsWith('MIRA_PG_') || k.startsWith('MIRA_S3_')) && v)
  )
    throw Error('本命令仅处理本机 SQLite 数据。使用中心存储时，请使用中心备份与恢复命令。')
  if (mode === 'restore' && (!source || !target))
    throw Error('用法为 npm run restore -- 快照目录 新的数据目录。请指定尚不存在的目标目录。')
  const output =
    mode === 'backup'
      ? await backupData(
          resolve(process.env.MIRA_DATA_DIR || '.data', 'mira.sqlite'),
          resolve(process.env.MIRA_BACKUP_DIR || 'backups'),
        )
      : await restoreData(resolve(source), resolve(target))
  console.log(
    mode === 'backup'
      ? '数据库已备份，完整性校验通过。'
      : '已恢复到新目录，原目录未修改。原登录会话和邀请码已失效，待执行任务均暂停。',
  )
  console.log(output.dir)
  if (output.requiresKey)
    console.log('含加密连接。请另外安全保存并使用原 connectors.key 或 MIRA_MASTER_KEY。')
  if (mode === 'restore') console.log('请先核对账号、连接和任务。确认后将 MIRA_DATA_DIR 指向恢复目录再启动。')
} catch (e) {
  console.error((e as Error).message)
  process.exitCode = 1
}
