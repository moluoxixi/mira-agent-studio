import { DatabaseSync } from 'node:sqlite'
import { resolve } from 'node:path'
import { AppError } from '@mira/server/guards'

// The OS releases this directory lock even if the executor is killed.
export function acquireInstance(folder: string) {
  const guard = new DatabaseSync(resolve(folder, 'instance.sqlite'))
  try {
    guard.exec('PRAGMA busy_timeout=0; BEGIN EXCLUSIVE')
  } catch (e) {
    guard.close()
    if ((e as { errcode?: number }).errcode === 5)
      throw new AppError('此目录已有 Mira 服务在运行。请检查现有进程或为节点配置独立的 MIRA_WORKER_DIR。')
    throw e
  }
  return guard
}
