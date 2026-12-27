import { serve } from '@hono/node-server'
import { createApp } from '../http/app.ts'

async function start() {
  const value = process.env.MIRA_HONO_PORT ?? '4311'
  if (!/^\d{1,5}$/.test(value) || Number(value) > 65535) throw Error('端口无效')
  const installed =
    process.env.MIRA_PLATFORM_CONFIG !== undefined || process.env.MIRA_PLATFORM_DB !== undefined
  const service = installed ? await (await import('./platform.ts')).openInstallation(process.env) : undefined
  const server = serve(
    {
      fetch: createApp(service?.platform).fetch,
      hostname: '127.0.0.1',
      port: Number(value),
    },
    (info) => console.log('MIRA_HONO_LISTENING http://127.0.0.1:' + info.port),
  )
  let stopped = false
  function stop() {
    if (stopped) return
    stopped = true
    server.close(() => service?.close())
    if ('closeAllConnections' in server) server.closeAllConnections()
  }
  server.once('error', () => {
    process.exitCode = 1
    console.error('MIRA_PLATFORM_START_FAILED')
    stop()
  })
  for (const signal of ['SIGINT', 'SIGTERM'] as const) process.once(signal, stop)
}

start().catch(() => {
  console.error('MIRA_PLATFORM_START_FAILED')
  process.exitCode = 1
})
