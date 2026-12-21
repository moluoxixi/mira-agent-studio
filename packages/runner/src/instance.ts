import { DatabaseSync } from 'node:sqlite'
import { resolve } from 'node:path'
import { AppError } from './guards.ts'

// A second HTTP port must not create a second scheduler for the same queue.
// The OS releases this SQLite lock even if the process is killed. The separate
// file leaves online backup and read-only inspection of mira.sqlite available.
export function acquireInstance(folder: string) {
  const guard = new DatabaseSync(resolve(folder, 'instance.sqlite'))
  try {
    guard.exec('PRAGMA busy_timeout=0; BEGIN EXCLUSIVE')
  } catch (e) {
    guard.close()
    if ((e as { errcode?: number }).errcode === 5)
      throw new AppError(
        '这个数据目录已有 Mira 服务在运行，请直接打开原网址。独立实例需指定其他 MIRA_DATA_DIR。',
      )
    throw e
  }
  return guard
}
