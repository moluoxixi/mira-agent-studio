import { createServer } from 'node:http'
import { once } from 'node:events'
import { pathToFileURL } from 'node:url'
import { readPrivate, ensure, failure } from '../../shared/src/authority.ts'
import { config } from './config.ts'
import { Journal, initializeGateway } from './journal.ts'
import { Authority, discover } from './provider.ts'
import { Credentials } from './credentials.ts'
import { Interactions } from './interactions.ts'
import { Dispatch } from './dispatch.ts'
import { installationRoute } from './internal.ts'
import { serviceRoute, deliverProgress } from './events.ts'
import { mcp } from './mcp.ts'
import { RemoteStock } from './remote.ts'
export { initializeGateway }
export async function serveGateway(raw: unknown, listenPort?: number) {
  const cfg = config(raw),
    base = new URL(cfg.origin)
  const authority = new Authority(cfg, await discover(cfg.issuer))
  await authority.validateBinding()
  const journal = new Journal(cfg)
  authority.measure = (kind) => journal.measure(kind)
  let credentials: Credentials
  try {
    credentials = new Credentials(journal, authority)
  } catch (error) {
    journal.db.close()
    throw error
  }
  const dispatcher = new Dispatch(credentials)
  const interactions = new Interactions(credentials)
  const remote = new RemoteStock(dispatcher)
  const server = createServer({ requestTimeout: 15000 }, async (req, res) => {
    try {
      const u = new URL(req.url!, base)
      ensure(req.headers.host === base.host && u.origin === base.origin, 403)
      res.setHeader('Cache-Control', 'no-store')
      res.setHeader('Referrer-Policy', 'no-referrer')
      res.setHeader('X-Content-Type-Options', 'nosniff')
      journal.check()
      if (u.pathname === '/gateway/v1/delegated/stock') return await remote.consume(req, res, u)
      if (
        [
          '/gateway/v1/operations/reconcile',
          '/gateway/v1/authority/events',
          '/api/enterprise/operations/events',
        ].includes(u.pathname)
      )
        return await serviceRoute(req, res, u, dispatcher)
      if (u.pathname.startsWith('/api/mcp/') || u.pathname.startsWith('/.well-known/'))
        return await mcp(req, res, u, dispatcher)
      if (req.method === 'POST' && u.pathname.startsWith('/gateway/v1/') && !u.pathname.endsWith('/start'))
        return await installationRoute(req, res, u, dispatcher, remote)
      ensure(u.pathname !== '/mcp', 404, 'not_found')
      return await interactions.handle(req, res, u)
    } catch (error) {
      failure(res, error)
    } finally {
      credentials.first.flush()
    }
  })
  // Replicas bind separate private ports behind one canonical public origin.
  const port = listenPort ?? (Number(base.port) || 443)
  ensure(Number.isInteger(port) && port > 0 && port < 65536, 500, 'invalid_listener')
  server.listen(port, '127.0.0.1')
  await once(server, 'listening')
  const stop = deliverProgress(journal)
  return {
    close: async () => {
      if (!server.listening) return
      await new Promise<void>((ok) => server.close(() => ok()))
      await stop()
      credentials.close()
      journal.db.close()
    },
  }
}
if (process.argv[1] && pathToFileURL(process.argv[1]).href === import.meta.url) {
  process.umask(0o077)
  const cfg = readPrivate(process.env.GATEWAY_CONFIG ?? '.data/gateway.json')
  if (process.argv[2] === 'init') initializeGateway(cfg)
  else
    await serveGateway(cfg, process.env.MIRA_GATEWAY_PORT ? Number(process.env.MIRA_GATEWAY_PORT) : undefined)
}
