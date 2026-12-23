import { Store } from '../../infrastructure/storage/store.ts'
import { Controller, Get, Inject, Req, Res } from '@nestjs/common'
import type { FastifyReply } from 'fastify'
import { isIP } from 'node:net'
import { allow, check } from '@mira/runner/guards'
import { cookie, current, identify, header } from '../../http/common.ts'
import { AccessMode, ApiPost, Call } from '../../http/routes.ts'
import { HTTP, type ApiRequest, type MemberCall, type HttpConfig } from '../../http/types.ts'

function sessionHeader(s: HttpConfig, session: { token: string; age: number }) {
  return s.cookieName + '=' + session.token + s.cookieFlags + '; Max-Age=' + session.age
}
function flow(s: HttpConfig) {
  const secure = !!s.options.origin
  return {
    name: secure ? '__Host-mira_flow' : 'mira_flow',
    flags: '; Path=/; HttpOnly; SameSite=Lax' + (secure ? '; Secure' : ''),
  }
}

function source(req: ApiRequest, secure: boolean) {
  const remote = req.raw.socket.remoteAddress || 'unknown'
  if (
    secure &&
    process.env.MIRA_TRUST_PROXY_IP === '1' &&
    ['127.0.0.1', '::1', '::ffff:127.0.0.1'].includes(remote)
  ) {
    const ip = header(req, 'x-real-ip') || ''
    check(isIP(ip) > 0, '入口代理未设置有效的来源地址', 403)
    return isIP(ip) === 6 ? new URL('http://[' + ip + ']/').hostname : ip
  }
  return remote
}

@Controller('api')
export class SessionController {
  @Inject(Store) private readonly store!: Store
  @Inject(HTTP) private readonly config!: HttpConfig

  @Get('oidc/callback')
  @AccessMode('oidc')
  async callback(@Req() req: ApiRequest, @Res() reply: FastifyReply) {
    const s = this.config
    const { name, flags } = flow(s)
    const cookies = [name + '=' + flags + '; Max-Age=0']
    let location = '/#login-failed'
    try {
      const session = await s.sso.finish(this.store, cookie(req, name), req.mira.url)
      this.store.logout(req.mira.ticket)
      await this.store.control?.flush()
      cookies.push(sessionHeader(s, session))
      location = '/'
    } catch {
      // Forget the one-use flow even when the exchange was refused.
    }
    reply.code(303).header('Set-Cookie', cookies).header('Location', location).send()
  }

  @ApiPost('oidc', { access: 'entry' })
  async oidc(@Req() req: ApiRequest, @Res({ passthrough: true }) reply: FastifyReply) {
    const s = this.config
    allow(s.sso.enabled && s.inviteOnly && !current(req, this.store, s.inviteOnly))
    const result = await s.sso.start(req.mira.url.origin, req.body.code)
    const { name, flags } = flow(s)
    reply.header('Set-Cookie', name + '=' + result.ticket + flags + '; Max-Age=300')
    return { url: result.url }
  }

  @ApiPost(['login', 'register', 'start'], { access: 'entry' })
  async enter(@Req() req: ApiRequest, @Res({ passthrough: true }) reply: FastifyReply) {
    const s = this.config
    const { store } = this
    const { sso, inviteOnly } = s
    const {
      body: input,
      mira: { ticket, url },
    } = req
    let user = current(req, this.store, s.inviteOnly)
    if (url.pathname === '/api/start') {
      if (!user) {
        if (inviteOnly) return { gate: 'login', sso: sso.enabled || undefined }
        if (input.signIn === true) return { gate: 'login', local: true }
        const session = store.onboard()
        reply.header('Set-Cookie', sessionHeader(s, session))
        user = session.user
      }
    } else {
      const registration = url.pathname === '/api/register'
      if (registration) allow(!user, '已登录的成员可直接在切换团队菜单中加入团队')
      const release = await s.admission.reserve(source(req, !!s.options.origin), registration)
      if (!release) {
        reply.header('Retry-After', '60').code(429)
        return { message: registration ? '注册尝试过多，请一分钟后重试' : '登录尝试过多，请一分钟后重试' }
      }
      const session = await (registration ? store.register(input) : store.login(input))
      await release()
      store.logout(ticket)
      reply.header('Set-Cookie', sessionHeader(s, session))
      user = session.user
    }
    identify(req, user)
    const first = store.profile(user).teams[0]
    if (!first) return { gate: 'join' }
    if (store.enterprise) await store.enterprise.prepare(first.id, user, req.mira.signal)
    return this.snapshot(user, undefined, input.skillView === 'index')
  }

  private snapshot(user: string, team?: string, skillIndexOnly = false) {
    const {
      store,
      config: { inviteOnly },
    } = this
    return {
      ...store.state(user, team, skillIndexOnly),
      inviteOnly,
      originals: store.control?.info().objects || undefined,
    }
  }
  @ApiPost('sync')
  sync(@Call() { user, input }: MemberCall) {
    return this.store.sync(user, input.team, input.stamp)
  }
  @ApiPost('state')
  state(@Call() { user, input }: MemberCall) {
    return this.snapshot(user, input.team, input.skillView === 'index')
  }
  @ApiPost('password')
  async password(@Call() { user, input }: MemberCall, @Res({ passthrough: true }) reply: FastifyReply) {
    const s = this.config
    reply.header('Set-Cookie', sessionHeader(s, await this.store.changePassword(user, input)))
    return { ok: true }
  }
  @ApiPost('revoke')
  revoke(@Call() { user, ticket }: MemberCall) {
    this.store.revokeOthers(user, ticket)
    return { ok: true }
  }
  @ApiPost('profile')
  async profile(@Call() { user, input }: MemberCall) {
    await this.store.editAccount(user, input)
    return { ok: true }
  }
  @ApiPost('logout')
  logout(@Call() { ticket }: MemberCall, @Res({ passthrough: true }) reply: FastifyReply) {
    const s = this.config
    this.store.logout(ticket)
    reply.header('Set-Cookie', sessionHeader(s, { token: '', age: 0 }))
    return { ok: true }
  }
}
