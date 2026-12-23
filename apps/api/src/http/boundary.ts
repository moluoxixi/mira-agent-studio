import { status, type ApiProblem } from '@mira/contracts/http'
import { Store } from '../infrastructure/storage/store.ts'
import {
  Catch,
  Inject,
  Injectable,
  type ArgumentsHost,
  type CanActivate,
  type ExceptionFilter,
  type ExecutionContext,
} from '@nestjs/common'
import { Reflector } from '@nestjs/core'
import type { FastifyInstance, FastifyReply } from 'fastify'
import { AppError, allow, check, digest } from '@mira/runner/guards'
import { ImpactRequired } from '../modules/governance/public.ts'
import { cookie, current, header, identify, json } from './common.ts'
import { heavyRequest, overload } from './pressure.ts'
import { accessKey, impactKey, type Access } from './routes.ts'
import { HTTP, type ApiRequest, type HttpConfig, type Services } from './types.ts'

export function registerTransport(
  fastify: FastifyInstance,
  { store, options: { log } }: Pick<Services, 'store' | 'options'>,
) {
  // A controller may be accepting a streamed file, MCP, or JSON. Do not
  // consume the stream in a generic parser before the access mode is known.
  fastify.removeAllContentTypeParsers()
  fastify.addContentTypeParser('*', (_request, stream, done) => done(null, stream))
  fastify.decorateRequest('mira', null)
  const library = store.enterprise?.library
  if (library)
    fastify.addHook('onRequest', (_request, _response, next) => {
      library.within(next)
    })
  fastify.addHook('onRequest', async (request, response) => {
    const res = response.raw
    res.setHeader('X-Request-ID', request.id)
    res.setHeader('X-Content-Type-Options', 'nosniff')
    res.setHeader('Referrer-Policy', 'no-referrer')
    if (!log) return
    const start = performance.now()
    // Only log registered templates. No paths, parameters or caller-supplied ids.
    const template = request.routeOptions.url
    const route = template && template !== '/*' ? template : request.url.startsWith('/api/') ? '/api/*' : '*'
    const method = ['POST', 'GET', 'HEAD', 'OPTIONS', 'PUT', 'DELETE', 'PATCH'].includes(request.method)
      ? request.method
      : 'OTHER'
    res.once('close', () =>
      log({
        requestId: request.id,
        route,
        method,
        status: res.writableFinished ? res.statusCode : 499,
        ms: Math.round(performance.now() - start),
      }),
    )
  })
  fastify.addHook('onSend', async (request, response, payload) => {
    const state = (request as ApiRequest).mira
    const res = response.raw
    if (
      !store.control ||
      !state ||
      !state.url.pathname.startsWith('/api/') ||
      state.delivered ||
      res.headersSent ||
      res.destroyed
    )
      return payload
    try {
      await store.control.flush()
      return payload
    } catch {
      for (const name of ['set-cookie', 'location', 'content-disposition', 'content-length']) {
        response.removeHeader(name)
        res.removeHeader(name)
      }
      response.code(503).type('application/json; charset=utf-8')
      return JSON.stringify({ message: '中心存储不可用，操作未确认。请联系部署管理员。' })
    }
  })
}

@Injectable()
export class RequestGuard implements CanActivate {
  @Inject(Store) private readonly store!: Store
  @Inject(HTTP) private readonly config!: HttpConfig
  @Inject(Reflector) private readonly metadata!: Reflector

  async canActivate(context: ExecutionContext) {
    const http = context.switchToHttp()
    const req = http.getRequest<ApiRequest>()
    const res = http.getResponse<FastifyReply>().raw
    const mode = this.metadata.get<Access | undefined>(accessKey, context.getHandler())
    const { store } = this
    const {
      options: { origin },
      cookieName,
      sso,
      admission,
    } = this.config
    const host = req.headers.host || ''
    allow(origin ? origin === 'https://' + host : /^(?:localhost|127\.0\.0\.1)(?::\d+)?$/.test(host))
    const base = origin || 'http://' + host
    const url = new URL(req.url, base)
    const path = url.pathname
    allow(url.origin === base && path === req.url.split('?')[0])
    const ticket = cookie(req, cookieName)
    // IncomingMessage.close can mean the POST body finished. A response close
    // before finish is the relevant cancellation for an ongoing model stream.
    const ctl = new AbortController()
    res.once('close', () => {
      if (!res.writableFinished) ctl.abort()
    })
    if (res.destroyed) ctl.abort()
    // The request may outlive its browser or the application. Stop active
    // generation and release reservations before the store closes.
    const signal = AbortSignal.any([this.config.shutdown, ctl.signal])
    req.mira = { url, ticket, login: digest(ticket), signal }
    if (mode === 'assets' && !path.startsWith('/api/') && path !== '/api') return true
    res.setHeader('Cache-Control', 'no-store')
    store.control?.assertOnline()
    check(req.method !== 'HEAD', '只支持 POST 请求', 405)
    if (mode === 'architecture' || (mode === 'oidc' && sso.enabled)) return true
    if (mode === 'machine') return true
    if (mode === 'events' || mode === 'agent' || mode === 'card') {
      check(
        Object.values(req.params).every((v) => /^[\w-]+$/.test(v)),
        '未找到接口',
        404,
      )
      if (mode === 'events') {
        identify(req, current(req, this.store, this.config.inviteOnly))
        return true
      }
      const authorization = req.headers.authorization
      if (authorization) {
        allow(!ticket && !req.headers.origin, '协作服务请只使用短期凭据')
        req.mira.peer = await sso.peer(store, authorization, req.params.team, req.params.agent)
      }
      if (mode === 'card') return true
    }
    const source = header(req, 'origin'),
      site = header(req, 'sec-fetch-site')
    allow(req.mira.peer || (!source && url.protocol === 'http:') || source === url.origin)
    allow(!site || site === 'same-origin' || site === 'none')
    check(req.method === 'POST', '只支持 POST 请求', 405)
    if (mode !== 'upload') req.body = await json(req)
    if (mode === 'entry') return true
    identify(req, current(req, this.store, this.config.inviteOnly))
    if (mode === 'assets') throw new AppError('未找到接口', 404)
    if ((mode === 'upload' || heavyRequest(path, req.body)) && admission.busy()) {
      res.setHeader('Retry-After', '5')
      overload()
    }
    if (
      store.enterprise &&
      req.mira.user &&
      (path !== '/api/enterprise' || req.body.route === 'knowledge/search')
    ) {
      const team = mode === 'agent' ? req.params.team : req.body?.team
      if (
        typeof team === 'string' &&
        store.db.prepare('SELECT 1 FROM memberships WHERE user=? AND team=?').get(req.mira.user, team)
      ) {
        await store.enterprise.prepare(team, req.mira.user, signal)
        allow(current(req, store, this.config.inviteOnly) === req.mira.user, '会话已变化，请重新登录。')
      }
    }
    if (this.metadata.get<boolean>(impactKey, context.getHandler())) req.body.impactCheck = true
    return true
  }
}

@Catch()
export class ApiErrors implements ExceptionFilter {
  catch(error: unknown, host: ArgumentsHost) {
    const reply = host.switchToHttp().getResponse<FastifyReply>()
    const res = reply.raw
    if (res.headersSent || res.destroyed || reply.sent) {
      if (!res.destroyed && !res.writableEnded) res.end()
      return
    }
    if (error instanceof ImpactRequired) {
      reply
        .code(status.conflict)
        .send({ message: error.message, impactPreview: error.preview } satisfies ApiProblem)
    } else if (error instanceof AppError) {
      const code = 'code' in error ? error.code : undefined
      const message: ApiProblem = { message: error.message }
      if (
        error.status === status.conflict &&
        (code === 'RECONFIRM_REQUIRED' || code === 'SUBMISSION_CONFLICT')
      )
        message.code = code
      reply.code(error.status).send(message)
    } else {
      reply.code(status.failed).send({ message: '服务暂时不可用，请稍后重试' } satisfies ApiProblem)
    }
  }
}
