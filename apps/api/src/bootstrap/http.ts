import 'reflect-metadata'
import { closeInOrder } from '@mira/runner/shutdown'
import { fileURLToPath } from 'node:url'
import type { Server } from 'node:http'
import { check } from '@mira/runner/guards'
import { Jobs, Admission } from '../modules/jobs/public.ts'
import { Runtime } from '../modules/runtime/public.ts'
import { EnterpriseLogin } from '../modules/identity/public.ts'
import { expireFiles } from '../modules/files/public.ts'
import type { Options } from '../http/types.ts'
import type { Store } from '../infrastructure/storage/store.ts'

// Load the decorators with the project's config, independent of process.cwd().
// Don't leave the compiler active for later imports by models, workers or Vite.
const unregister = import.meta.url.endsWith('.ts')
  ? (await import('tsx/esm/api')).register({
      tsconfig: fileURLToPath(new URL('../../tsconfig.json', import.meta.url)),
    })
  : undefined
const { createApp } = await import('../http/app.ts').finally(unregister)

export async function application(store: Store, opts: Options = {}) {
  // Public hostnames are opt-in. TLS is terminated by a proxy on this machine.
  const origin = opts.origin
  if (origin) {
    const u = new URL(origin)
    check(
      u.protocol === 'https:' && u.origin === origin && !opts.dev,
      'MIRA_ORIGIN 需为 HTTPS 源地址，不带末尾斜线，且仅可用于构建版',
    )
  }
  const inviteOnly = Boolean(origin || opts.inviteOnly || store.enterprise)
  if (store.enterprise) {
    check(
      !store.db.prepare('SELECT 1 FROM miraLibraryRoots LIMIT 1').get(),
      '当前安装已存在旧知识库。请先离线核对归属和引用，再启用企业服务。',
      409,
    )
  }
  const cookieName =
    (origin ? '__Host-mira_session' : 'mira_session') +
    (store.enterprise ? '_' + store.enterprise.cookieSuffix : '')
  const cookieFlags = origin
    ? '; HttpOnly; Path=/; SameSite=Strict; Secure'
    : '; HttpOnly; Path=/api; SameSite=Strict'
  const runtime = new Runtime(store, opts.generate, opts.sandbox)
  const jobs = new Jobs(runtime, opts.dispatcher)
  const sso = new EnterpriseLogin()

  let restoring: Promise<void> | undefined
  const restore = () =>
    (restoring ??= opts.sandbox?.restore(store).finally(() => {
      restoring = undefined
    }))
  const cleanup = setInterval(() => {
    runtime.clearExpired()
    store.expireGrants()
    expireFiles(store.db)
    void store.control?.flush().catch(() => {})
    void restore()?.catch(() => console.error('暂时无法核对工作区回收状态'))
  }, 60000)
  cleanup.unref()

  const admission = new Admission(opts.dispatcher, opts.busy)
  const shutdown = new AbortController()
  const services = {
    shutdown: shutdown.signal,
    store,
    options: opts,
    admission,
    runtime,
    jobs,
    sso,
    restore,
    inviteOnly,
    cookieFlags,
    cookieName,
  }
  let closing: Promise<void> | undefined
  const closeWorker = () =>
    (closing ??= (async () => {
      shutdown.abort()
      clearInterval(cleanup)
      admission.close()
      await closeInOrder(
        () => jobs.close(),
        () => restoring,
      )
    })())
  const app = await createApp(services).catch(async (error) => {
    await closeWorker()
    throw error
  })
  const server: Server = app.getHttpServer()
  server.once('listening', () => {
    store.recoverInterruptedRuns()
    void restore()?.catch(() => console.error('启动时未能核对工作区回收状态'))
    jobs.startWorker()
    if (store.control) void store.control.flush().catch(() => {})
  })

  let disposed: Promise<void> | undefined
  async function disposeApp() {
    // Initiate both immediately so no new client can arrive while the worker
    // drains. A failed drain must not let the store close before the last reply.
    const results = await Promise.allSettled([closeWorker(), app.close()])
    const errors = results.flatMap((r) => (r.status === 'rejected' ? [r.reason] : []))
    if (errors.length) throw new AggregateError(errors, 'HTTP 服务未正常关闭')
  }
  const dispose = () => (disposed ??= disposeApp())
  server.once('close', () => {
    void dispose().catch(() => console.error('关闭 HTTP 服务失败'))
  })
  return Object.assign(server, { closeWorker, dispose })
}
