import { resolve } from 'node:path'
import { archiveCentral, restoreCentral } from '../server/central-backup.ts'
import { AppError, check } from '../server/core.ts'
import { loadSecrets } from '../server/secrets.ts'
process.umask(0o077)
try {
  await loadSecrets()
  const [mode, source] = process.argv.slice(2)
  if (mode === 'backup') {
    const result = await archiveCentral(resolve(process.env.MIRA_BACKUP_DIR || 'backups'))
    console.log('已加密备份 ' + result.count + ' 条记录，包含对象内容。请另外保存原主密钥。')
    console.log(result.file)
  } else {
    check(
      ['restore', 'import'].includes(mode) && source,
      '请指定中心备份文件或本机快照目录，并将 MIRA_STORAGE_ID 设为新的标识',
    )
    const result = await restoreCentral(resolve(source), mode === 'import')
    console.log('已恢复 ' + result.count + ' 条记录。原登录会话、邀请码和待办授权已失效，未完成任务已暂停。')
  }
} catch (e) {
  console.error(e instanceof AppError ? e.message : '处理失败，请检查快照、存储权限和可用空间')
  process.exitCode = 1
}
