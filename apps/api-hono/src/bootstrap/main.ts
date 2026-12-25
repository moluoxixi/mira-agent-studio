import { serve } from '@hono/node-server'
import { createApp } from '../http/app.ts'

const value = process.env.MIRA_HONO_PORT ?? '4311'
if (!/^\d{1,5}$/.test(value) || Number(value) > 65535) {
  throw Error('MIRA_HONO_PORT 必须是 0 到 65535 之间的整数')
}

const server = serve({ fetch: createApp().fetch, hostname: '127.0.0.1', port: Number(value) }, (info) => {
  console.log('MIRA_HONO_LISTENING http://127.0.0.1:' + info.port)
})
for (const signal of ['SIGINT', 'SIGTERM'] as const) {
  process.once(signal, () => server.close())
}
