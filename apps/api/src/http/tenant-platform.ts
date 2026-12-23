import { readFile } from 'node:fs/promises'
import { join } from 'node:path'
import type { Workbench } from '../modules/authorization/public.ts'
import { ZodError } from 'zod'
import {
  Get,
  Catch,
  Controller,
  Post,
  Module,
  Req,
  Res,
  type ArgumentsHost,
  HttpException,
} from '@nestjs/common'
import { NestFactory } from '@nestjs/core'
import { FastifyAdapter, type NestFastifyApplication } from '@nestjs/platform-fastify'
import type { FastifyRequest, FastifyReply } from 'fastify'
import {
  type TenantKnowledge,
  type DirectoryService,
  type EnvironmentsService,
  type RuntimeService,
  type ConversationsService,
  type ApprovalsService,
  requireThat,
  errors,
  errorCode,
  parseObject,
} from '../modules/tenant-knowledge/public.ts'

const maxBytes = 32 * 1024
@Catch()
class PlatformErrorFilter {
  catch(error: unknown, context: ArgumentsHost) {
    const response = context.switchToHttp().getResponse<FastifyReply>()
    const missing = error instanceof HttpException && error.getStatus() === 404
    return reject(response, missing ? 'NOT_VISIBLE' : 'INVALID_REQUEST')
  }
}
function reject(reply: FastifyReply, code: keyof typeof errors) {
  return reply.code(errors[code]).send({ code })
}

export async function tenantApplication(
  knowledge: TenantKnowledge,
  runtime: RuntimeService,
  handlers: {
    directory: DirectoryService
    environments: EnvironmentsService
    conversations: ConversationsService
    approvals: ApprovalsService
  },
  workbench?: Workbench,
) {
  @Controller()
  class PlatformController {
    @Get('/api/oidc/callback')
    async callback(@Req() req: FastifyRequest, @Res() res: FastifyReply) {
      return this.authorize(req, res)
    }
    @Post([
      '/api/start',
      '/api/state',
      '/api/sync',
      '/api/oidc',
      '/api/logout',
      '/api/backchannel/logout',
      '/api/business',
      '/api/agent-tools',
      '/api/assigned-inventory',
      '/api/gateway/assignments/check',
      '/api/gateway/assignments/consume',
      '/api/enterprise/events',
      '/api/gateway/events',
      '/api/gateway-admin',
      '/api/gateway/dispatch-authorizations/consume',
      '/api/gateway/dispatch-authorizations/check',
    ])
    async authorize(@Req() req: FastifyRequest, @Res() res: FastifyReply) {
      if (!workbench) return reject(res, 'NOT_VISIBLE')
      try {
        const path = req.url.split('?')[0]
        const form = path === '/api/backchannel/logout'
        if (req.method === 'POST')
          requireThat(
            (req.raw.headersDistinct.authorization?.length ?? 0) <= 1 &&
              !req.url.includes('?') &&
              Buffer.isBuffer(req.body) &&
              req.headers['content-type']?.split(';')[0] ===
                (form ? 'application/x-www-form-urlencoded' : 'application/json'),
          )
        const result = await workbench.route({
          path,
          url: req.url,
          body:
            req.method === 'GET'
              ? undefined
              : form
                ? (req.body as Buffer).toString('utf8')
                : parseObject(req.body as Buffer),
          cookie: req.headers.cookie ?? '',
          origin: req.headers.origin,
          authorization: req.headers.authorization,
          actor: req.headers['x-mira-user'] as string | undefined,
        })
        if (result.cookie) res.header('Set-Cookie', result.cookie)
        if (result.location) return res.header('Location', result.location).code(303).send()
        return res.code(200).send(result.payload)
      } catch (e) {
        return reject(res, e instanceof ZodError ? 'INVALID_REQUEST' : errorCode(e))
      }
    }
    @Post([
      '/api/v1/session',
      '/api/v1/runtime/:operation',
      '/api/v1/knowledge/:operation',
      ...Object.keys(handlers).map((name) => '/api/v1/' + name + '/:operation'),
    ])
    async handle(@Req() req: FastifyRequest, @Res() res: FastifyReply) {
      let binding: { header: string; release: () => void; accept: (r: unknown) => void } | undefined
      const stop = new AbortController()
      const abort = () => stop.abort()
      res.raw.once('close', abort)
      try {
        let auth = req.headers.authorization
        if (workbench && !req.url.startsWith('/api/v1/runtime/')) {
          requireThat(!auth, 'FORBIDDEN')
          binding = await workbench.bind(
            req.headers.cookie ?? '',
            req.headers.origin,
            req.headers['x-mira-user'],
            req.url,
          )
          auth = binding.header
        } else requireThat(auth && req.raw.headersDistinct.authorization?.length === 1, 'UNAUTHENTICATED')
        requireThat(
          req.headers['content-type']?.split(';', 1)[0].trim().toLowerCase() === 'application/json' &&
            Buffer.isBuffer(req.body),
        )
        const path = req.url
        const session = path === '/api/v1/session'
        const op = session ? 'session' : path.slice(path.lastIndexOf('/') + 1)
        requireThat(!path.includes('?'))
        requireThat(session || (/^[a-z]+$/.test(op) && op !== 'session'))
        const area = path.split('/')[3]
        const input = parseObject(req.body)
        if (area === 'runtime') return res.code(200).send(await runtime.handle(auth, op, input, stop.signal))
        if (area === 'conversations' && (op === 'answer' || op === 'check'))
          return res.code(200).send(runtime.answer(auth, input, op === 'check'))
        if (Object.hasOwn(handlers, area)) {
          const result = await handlers[area as keyof typeof handlers].handle(auth, op, input)
          binding?.accept(result)
          return res.code(200).send(result)
        }
        requireThat(session || area === 'knowledge')
        const output = await knowledge.execute(auth, op, input, stop.signal)
        return res.code(200).send(output)
      } catch (err) {
        return reject(res, errorCode(err))
      } finally {
        binding?.release()
        res.raw.off('close', abort)
      }
    }
  }
  @Module({ controllers: [PlatformController] })
  class PlatformModule {}
  const adapter = new FastifyAdapter({
    logger: false,
    exposeHeadRoutes: false,
    skipMiddie: true,
    bodyLimit: maxBytes,
    requestIdHeader: false,
  })
  const fastify = adapter.getInstance()
  if (workbench) {
    for (const path of ['/', '/index.html', '/mira.svg', '/assets/:file'])
      fastify.get(path, async (req, reply) => {
        const file = req.url === '/' ? 'index.html' : req.url.slice(1)
        if (!/^(index\.html|mira\.svg|assets\/[a-zA-Z0-9_.-]+\.(?:js|css))$/.test(file))
          return reject(reply, 'NOT_VISIBLE')
        const type = file.endsWith('.js')
          ? 'text/javascript'
          : file.endsWith('.css')
            ? 'text/css'
            : file.endsWith('.svg')
              ? 'image/svg+xml'
              : 'text/html'
        try {
          const bytes = await readFile(join(workbench.webRoot, file))
          return reply
            .header(
              'Content-Security-Policy',
              "default-src 'self'; style-src 'self' 'unsafe-inline'; img-src 'self' data:; object-src 'none'; frame-ancestors 'none'; base-uri 'none'",
            )
            .type(type)
            .send(bytes)
        } catch {
          return reject(reply, 'NOT_VISIBLE')
        }
      })
  }
  fastify.removeAllContentTypeParsers()
  fastify.addContentTypeParser('*', { parseAs: 'buffer', bodyLimit: maxBytes }, (_req, body, done) =>
    done(null, body),
  )
  fastify.addHook('onRequest', async (_req, reply) => {
    reply.header('Cache-Control', 'no-store')
    reply.header(
      'Content-Security-Policy',
      "default-src 'self'; object-src 'none'; frame-ancestors 'none'; base-uri 'none'; form-action 'none'",
    )
    reply.header('Referrer-Policy', 'no-referrer')
    reply.header('X-Content-Type-Options', 'nosniff')
  })
  const app = await NestFactory.create<NestFastifyApplication>(PlatformModule, adapter, {
    logger: false,
    abortOnError: false,
    bodyParser: false,
  })
  try {
    app.useGlobalFilters(new PlatformErrorFilter())
    await app.init()
    await fastify.ready()
    return app
  } catch (err) {
    await app.close().catch(() => {})
    throw err
  }
}
