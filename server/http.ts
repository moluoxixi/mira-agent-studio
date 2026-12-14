import { createServer } from 'node:http'
import { getRequestListener } from '@hono/node-server'
import { createApp } from './http/app.ts'
import { check } from './core.ts'
import { Jobs } from './jobs.ts'
import { Runtime } from './runtime.ts'
import { EnterpriseLogin } from './oidc.ts'
import { expireFiles } from './file-assets.ts'
import { Admission } from './admission.ts'
import type { Options } from './http/types.ts'
import type { Store } from './store.ts'

export function application(store: Store, opts: Options = {}) {
  // Public hostnames are opt-in. TLS is terminated by a proxy on this machine.
  const origin = opts.origin
  if (origin) {
    const u = new URL(origin)
    check(
      u.protocol === 'https:' && u.origin === origin && !opts.dev,
      'MIRA_ORIGIN 需为 HTTPS 源地址，不带末尾斜线，且仅可用于构建版',
    )
  }
  const inviteOnly = Boolean(origin || opts.inviteOnly)
  const cookieName = origin ? '__Host-mira_session' : 'mira_session'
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
    void restore()
  }, 60000)
  cleanup.unref()

  const admission = new Admission(opts.dispatcher, opts.busy)
  const app = createApp({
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
  })
  const server = createServer(getRequestListener(app.fetch, { overrideGlobalObjects: false }))
  let closing: Promise<void> | undefined
  const closeWorker = () =>
    (closing ??= (async () => {
      clearInterval(cleanup)
      admission.close()
      await jobs.close()
      await restoring
    })())
  server.on('listening', () => {
    store.recoverInterruptedRuns()
    void restore()
    jobs.startWorker()
    if (store.control) void store.control.flush().catch(() => {})
  })

  server.on('close', () => {
    void closeWorker()
  })
  return Object.assign(server, { closeWorker })
}
