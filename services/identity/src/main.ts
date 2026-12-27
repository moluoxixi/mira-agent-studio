import { startDelivery } from './delivery.ts'
import { createPublicKey } from 'node:crypto'
import { once } from 'node:events'
import { pathToFileURL } from 'node:url'
import { consent, resolve, assignment } from './custody.ts'
import { Administration, enterprise } from './manage.ts'
import { Directory, settings } from './store.ts'
import { initialize } from './initialize.ts'
import { authenticated, protocol, restrict, SignIn } from './protocol.ts'
import { authorityServer, readPrivate, ensure, failure, reply } from '../../shared/src/authority.ts'
export { initialize }
export async function serveIdentity(raw: unknown) {
  const cfg = settings.parse(raw)
  const dir = new Directory(cfg)
  const base = new URL(cfg.issuer)
  let provider = protocol(dir)
  let handler = provider.callback()
  const admin = new Administration()
  const login = new SignIn()
  const server = authorityServer(async (req, res) => {
    try {
      dir.check()
      const u = new URL(req.url!, base)
      ensure(
        req.headers.host === base.host &&
          u.origin === base.origin &&
          req.url === u.pathname + u.search &&
          (req.headersDistinct.authorization?.length ?? 0) <= 1,
        403,
      )
      ensure(
        !/^\/(auth|token)\/?$/i.test(u.pathname) || u.pathname === '/auth' || u.pathname === '/token',
        404,
      )
      res.setHeader('Cache-Control', 'no-store')
      res.setHeader('Referrer-Policy', 'no-referrer')
      res.setHeader('X-Content-Type-Options', 'nosniff')
      if (u.pathname === '/jwks' && req.method === 'GET') {
        const keys = dir.keys().map((key) => ({
          ...createPublicKey({ key, format: 'jwk' }).export({ format: 'jwk' }),
          alg: key.alg,
          kid: key.kid,
          use: 'sig',
        }))
        return reply(res, 200, { keys })
      }
      if (u.pathname === '/admin')
        return await admin.handle(req, res, dir, login, u.searchParams, () => {
          provider = protocol(dir)
          handler = provider.callback()
        })
      if (u.pathname === '/federation/callback') return await login.federation.callback(dir, req, res, u)
      if (u.pathname.startsWith('/delegations/'))
        return await consent(dir, provider, login.authenticate.bind(login, dir), req, res, u)
      if (
        ['/iam/v1/custody/existing', '/iam/v1/custody/exchange', '/iam/v1/delegations'].includes(u.pathname)
      ) {
        const c = authenticated(req, dir)
        ensure(c && cfg.custody.some((x) => x.client === c.id), 403)
        return await resolve(dir, provider, c.id, req, res, u)
      }
      if (u.pathname === '/iam/v1/assignments/resolve') {
        const c = authenticated(req, dir)
        ensure(c, 403)
        return await assignment(dir, c.id, req, res, u)
      }
      if (u.pathname.startsWith('/iam/v1/')) return await enterprise(req, res, dir, u)
      if (u.pathname.startsWith('/interaction/')) return await login.interact(req, res, provider, dir, u)
      if (u.pathname === '/.well-known/oauth-authorization-server')
        req.url = '/.well-known/openid-configuration'
      if (u.pathname === '/auth' || u.pathname === '/token') await restrict(req, u, dir)
      return await handler(req, res)
    } catch (error) {
      failure(res, error)
    }
  })
  server.listen(Number(base.port) || 443, '127.0.0.1')
  await once(server, 'listening')
  const stopDelivery = startDelivery(dir)
  return {
    close: async () => {
      if (!server.listening) return
      await new Promise<void>((ok) => server.close(() => ok()))
      await stopDelivery()
      dir.db.close()
    },
  }
}
if (process.argv[1] && pathToFileURL(process.argv[1]).href === import.meta.url) {
  process.umask(0o077)
  const config = readPrivate(process.env.IAM_CONFIG ?? '.data/identity.json')
  if (process.argv[2] === 'init') await initialize(config, readPrivate(process.argv[3]))
  else await serveIdentity(config)
}
