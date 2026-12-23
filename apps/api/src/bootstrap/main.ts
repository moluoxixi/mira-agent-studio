import { closeInOrder } from '@mira/runner/shutdown'
import { mkdirSync } from 'node:fs'
import { resolve } from 'node:path'
import { application } from './http.ts'
import { openStorage, openQueue, closeStorage } from '../infrastructure/storage/storage.ts'
import { unload } from '../modules/models/public.ts'
import { targets } from '../modules/connections/public.ts'
import { acquireInstance } from '@mira/runner/instance'
import { remoteFromEnv } from '../modules/execution/public.ts'
import type { Runner } from '@mira/runner/sandbox'
import { makeRunner } from '@mira/runner/controller'
import { loadSecrets } from '../infrastructure/config/secrets.ts'
import { AppError, check } from '@mira/runner/guards'

process.umask(0o077)
async function start() {
  const bao = await loadSecrets()
  targets()
  const folder = resolve(process.env.MIRA_DATA_DIR || '.data')
  mkdirSync(folder, { recursive: true })
  const guard = acquireInstance(folder)
  let store: Awaited<ReturnType<typeof openStorage>> | undefined
  let dispatcher: Awaited<ReturnType<typeof openQueue>>
  let sandbox: Runner | undefined
  let dev: Awaited<ReturnType<typeof import('./development.ts').development>> | undefined
  let server: Awaited<ReturnType<typeof application>> | undefined
  let closing = false
  async function close() {
    if (closing) return
    closing = true
    try {
      await closeInOrder(
        () => server?.dispose(),
        () => dispatcher?.close(),
        () => dev?.close(),
        unload,
        () => sandbox?.shutdown(),
        () => store && closeStorage(store),
      )
    } catch {
      console.error('部分组件关闭时出现异常，请核对存储和执行器状态')
      process.exitCode = 1
    } finally {
      guard.close()
    }
  }
  try {
    const origin = process.env.MIRA_ORIGIN
    const inviteOnly = Boolean(
      origin || process.env.MIRA_REQUIRE_LOGIN === '1' || process.env.MIRA_STUDIO_PLATFORM,
    )
    sandbox = process.env.MIRA_WORKERS !== undefined ? remoteFromEnv() : makeRunner(folder)
    store = await openStorage(folder)
    check(
      !inviteOnly || store.db.prepare('SELECT 1 FROM accounts WHERE login IS NOT NULL LIMIT 1').get(),
      '请先关闭登录限制，用本机模式在「个人资料」绑定管理员登录名和密码，再启用团队登录。',
    )
    dispatcher = await openQueue()
    if (process.argv.includes('--dev')) dev = await (await import('./development.ts')).development()
    server = await application(store, {
      dev: dev?.middlewares,
      origin,
      inviteOnly,
      sandbox,
      dispatcher,
      bao,
      log: (entry) => console.info(JSON.stringify(entry)),
    })
    const port = Number(process.env.PORT || 48231)
    server.once('error', async (error: NodeJS.ErrnoException) => {
      if (error.code === 'EADDRINUSE')
        console.error(
          '端口 ' + port + ' 已占用。如果已启动 Mira，请使用原来的窗口。否则请在 .env 中更改 PORT 并重试。',
        )
      else console.error('服务未能启动，请检查端口与运行环境')
      process.exitCode = 1
      await close()
    })
    server.listen(port, '127.0.0.1', () => {
      console.log('Mira Studio  ' + (origin || 'http://127.0.0.1:' + port))
    })
    process.on('SIGTERM', close)
    process.on('SIGINT', close)
  } catch (e) {
    await close()
    throw e
  }
}
try {
  await start()
} catch (error) {
  console.error(error instanceof AppError ? error.message : '启动失败，请检查本机服务和环境设置')
  process.exitCode = 1
}
