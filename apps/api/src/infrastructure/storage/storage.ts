import { closeInOrder } from '@mira/runner/shutdown'
import { resolve } from 'node:path'
import { Store } from './store.ts'
import { check } from '@mira/runner/guards'

// Never substitute a fresh local database when a central connection is incomplete.
export async function openStorage(folder: string) {
  const configured = (prefix: string) =>
    Object.entries(process.env).some(([k, v]) => k.startsWith(prefix) && v)
  if (configured('MIRA_PG_') || configured('MIRA_S3_')) {
    check(process.env.MIRA_PG_HOST, '请配置 PostgreSQL 主机，中心存储不自动切换至本机文件')
    check(!configured('MIRA_S3_') || process.env.MIRA_S3_URL, '请配置对象存储地址')
    return openCentral()
  }
  return new Store(resolve(folder, 'mira.sqlite'))
}
export async function openCentral() {
  const { PostgresControl } = await import('./postgres.ts')
  const store = new Store(':memory:')
  try {
    store.control = await PostgresControl.attach(store)
    return store
  } catch (error) {
    await closeStorage(store)
    throw error
  }
}
export async function openQueue() {
  if (Object.entries(process.env).some(([k, v]) => k.startsWith('MIRA_REDIS_') && v)) {
    const { connectDispatcher } = await import('../queue/dispatch.ts')
    return connectDispatcher()
  }
}
export async function closeStorage(store: Store) {
  await closeInOrder(
    () => store.telemetry?.close(),
    () => store.control?.close(),
    () => store.db.close(),
  )
}
