import { resolve } from 'node:path'
import { backupCli } from '../apps/api/src/modules/recovery/public.ts'
import { PostgresControl } from '../apps/api/src/infrastructure/storage/postgres.ts'
import { closeStorage } from '../apps/api/src/infrastructure/storage/storage.ts'
import { restoreCentral } from '../apps/api/src/infrastructure/storage/central-backup.ts'
import { AppError, check } from '@mira/runner/guards'
import { loadSecrets } from '../apps/api/src/infrastructure/config/secrets.ts'
process.umask(0o077)
try {
  await loadSecrets()
  const [mode, source] = process.argv.slice(2)
  if (mode === 'backup') {
    const store = await PostgresControl.open()
    try {
      const result = await backupCli(store)
      check(result.outcome.ok, result.outcome.message)
      console.log('已加密备份 ' + result.count + ' 条记录，包含对象内容。请另行保管原主密钥和最新删除记录。')
      console.log('到期时间', new Date(result.outcome.expires!).toISOString())
      console.log(result.location)
    } finally {
      await closeStorage(store)
    }
  } else {
    check(
      ['restore', 'import'].includes(mode) && source,
      '请指定中心备份文件或本机快照目录，并将 MIRA_STORAGE_ID 设为新的标识',
    )
    const result = await restoreCentral(resolve(source), mode === 'import')
    console.log(
      '已恢复 ' +
        result.count +
        ' 条记录。原登录会话、邀请码和待办授权已失效，未完成任务已暂停。团队和本人须重新授权消息接收。',
    )
    console.log(
      '暂勿上线。先按 docs/设计/技术设计/20-部署与恢复/README.md 核对授权、删除记录、待办及外部回执，避免重复执行。',
    )
  }
} catch (e) {
  console.error(e instanceof AppError ? e.message : '处理失败，请检查快照、存储权限和可用空间')
  process.exitCode = 1
}
