import { Hono } from 'hono'
import { isIP } from 'node:net'
import { allow, check } from '../core.ts'
import { cookie, current, identify, reply } from './common.ts'
import type { HandlerContext, Services, Web } from './types.ts'

function sessionHeader(s: Services, session: { token: string; age: number }) {
  return s.cookieName + '=' + session.token + s.cookieFlags + '; Max-Age=' + session.age
}
function flow(s: Services) {
  const secure = !!s.options.origin
  return {
    name: secure ? '__Host-mira_flow' : 'mira_flow',
    flags: '; Path=/; HttpOnly; SameSite=Lax' + (secure ? '; Secure' : ''),
  }
}

export function callback(s: Services) {
  const { sso, store } = s
  const { name, flags } = flow(s)
  return async (c: HandlerContext) => {
    const headers = new Headers()
    headers.append('Set-Cookie', name + '=' + flags + '; Max-Age=0')
    try {
      const session = await sso.finish(store, cookie(c, name), c.var.url)
      store.logout(c.var.ticket)
      await store.control?.flush()
      headers.append('Set-Cookie', sessionHeader(s, session))
      headers.set('Location', '/')
    } catch {
      headers.set('Location', '/#login-failed')
    }
    return new Response(null, { status: 303, headers })
  }
}
function source(c: HandlerContext, secure: boolean) {
  const remote = c.env.incoming.socket.remoteAddress || 'unknown'
  if (
    secure &&
    process.env.MIRA_TRUST_PROXY_IP === '1' &&
    ['127.0.0.1', '::1', '::ffff:127.0.0.1'].includes(remote)
  ) {
    const ip = c.req.header('x-real-ip') || ''
    check(isIP(ip) > 0, '入口代理未设置有效的来源地址', 403)
    return isIP(ip) === 6 ? new URL('http://[' + ip + ']/').hostname : ip
  }
  return remote
}

export function entryRoutes(s: Services) {
  const app = new Hono<Web>()
  const { sso, store, inviteOnly } = s
  app.post('/oidc', async (c) => {
    allow(sso.enabled && inviteOnly && !current(c, s))
    const result = await sso.start(c.var.url.origin, c.var.input.code)
    const { name, flags } = flow(s)
    c.env.outgoing.setHeader('Set-Cookie', name + '=' + result.ticket + flags + '; Max-Age=300')
    return reply({ url: result.url })
  })
  app.on('POST', ['/login', '/register', '/start'], async (c) => {
    const { input, ticket } = c.var
    let user = current(c, s)
    if (c.req.path === '/api/start') {
      if (!user) {
        if (inviteOnly) return reply({ gate: 'login', sso: sso.enabled || undefined })
        if (input.signIn === true) return reply({ gate: 'login', local: true })
        const session = store.onboard()
        c.env.outgoing.setHeader('Set-Cookie', sessionHeader(s, session))
        user = session.user
      }
    } else {
      const registration = c.req.path === '/api/register'
      if (registration) allow(!user, '已登录的成员可直接在切换团队菜单中加入团队')
      const release = await s.admission.reserve(source(c, !!s.options.origin), registration)
      if (!release) {
        c.env.outgoing.setHeader('Retry-After', '60')
        return reply(
          { message: registration ? '注册尝试过多，请一分钟后重试' : '登录尝试过多，请一分钟后重试' },
          429,
        )
      }
      const session = await (registration ? store.register(input) : store.login(input))
      await release()
      store.logout(ticket)
      c.env.outgoing.setHeader('Set-Cookie', sessionHeader(s, session))
      user = session.user
    }
    identify(c, user)
    if (!store.profile(user).teams.length) return reply({ gate: 'join' })
    return reply({ ...store.state(user), inviteOnly, originals: store.control?.info().objects || undefined })
  })
  return app
}

export function accountRoutes(s: Services) {
  const app = new Hono<Web>()
  const { store, inviteOnly } = s
  app.post('/sync', (c) => reply(store.sync(c.var.user, c.var.input.team, c.var.input.stamp)))
  app.post('/state', (c) =>
    reply({
      ...store.state(c.var.user, c.var.input.team),
      inviteOnly,
      originals: store.control?.info().objects || undefined,
    }),
  )
  app.post('/password', async (c) => {
    c.env.outgoing.setHeader(
      'Set-Cookie',
      sessionHeader(s, await store.changePassword(c.var.user, c.var.input)),
    )
    return reply({ ok: true })
  })
  app.post('/revoke', (c) => {
    store.revokeOthers(c.var.user, c.var.ticket)
    return reply({ ok: true })
  })
  app.post('/profile', async (c) => {
    await store.editAccount(c.var.user, c.var.input)
    return reply({ ok: true })
  })
  app.post('/logout', (c) => {
    store.logout(c.var.ticket)
    c.env.outgoing.setHeader('Set-Cookie', sessionHeader(s, { token: '', age: 0 }))
    return reply({ ok: true })
  })
  return app
}
