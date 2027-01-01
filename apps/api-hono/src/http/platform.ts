import type { Access } from '../modules/access/public.ts'
import {
  Database,
  Failure,
  choice,
  parseObject,
  shape,
  type Actor,
  type Handler,
  type Json,
  type Routes,
} from '../modules/core/public.ts'
import type { TrialCall } from '../modules/release/public.ts'
import { jobEvents } from './events.ts'
import { TrialEvents } from './trials.ts'
import { createWorkbench } from './workbench.ts'

const gatewayPaths = new Set([
  '/api/gateway/events',
  '/api/gateway/dispatch-authorizations/check',
  '/api/gateway/dispatch-authorizations/consume',
])

async function payload(request: Request, path: string) {
  if (
    request.headers.get('content-type')?.split(';')[0].trim().toLowerCase() !== 'application/json' ||
    !request.body
  )
    throw Failure.invalid()
  const limit = (path === '/api/v1/jobs/upload' ? 15 : 8) * 1024 * 1024
  if (Number(request.headers.get('content-length')) > limit) throw Failure.invalid()
  const reader = request.body.getReader()
  const parts: Uint8Array[] = []
  let size = 0
  try {
    for (;;) {
      const { value, done } = await reader.read()
      if (done) break
      size += value.byteLength
      if (size > limit) {
        await reader.cancel().catch(() => {})
        throw Failure.invalid()
      }
      parts.push(value)
    }
  } catch {
    throw Failure.invalid()
  } finally {
    reader.releaseLock()
  }
  return Buffer.concat(parts, size)
}

export class Platform {
  private readonly db: Database
  private readonly access: Access | null
  private readonly workbench: ReturnType<typeof createWorkbench> | null
  private readonly routes = new Map<string, Handler>()
  private readonly trials = new TrialEvents()
  private readonly installed = new Set<string>()
  nodeOperations: ReadonlySet<string> = new Set()
  gateway?: (path: string, headers: Headers, input: Json) => Promise<object>
  a2a?: (request: Request) => Promise<object>

  constructor(db: Database, access: Access | null) {
    this.db = db
    this.access = access
    this.workbench = access
      ? createWorkbench(db.config.environment.MIRA_PLATFORM_ROOT ?? process.cwd())
      : null
  }

  register(paths: Routes, service: { handle: Handler }) {
    for (const [domain, names] of Object.entries(paths)) {
      this.installed.add(domain)
      for (const name of names) {
        const path = '/api/v1/' + domain + '/' + name
        if (this.routes.has(path)) throw Failure.invalid()
        this.routes.set(path, service.handle.bind(service))
      }
    }
  }

  private async authenticate(request: Request, node = false) {
    const access = this.access
    if (!access) throw Failure.unauthorized()
    await access.refresh(request)
    const actor = this.db.transaction(() => access.authenticate(request.headers))
    const user = request.headers.get('x-mira-user'),
      tenant = request.headers.get('x-mira-tenant')
    const epoch = request.headers.get('x-mira-identity-epoch')
    if (
      [user, tenant, epoch].some((v) => v !== null) &&
      (user !== actor.actor || tenant !== actor.tenant || epoch !== String(actor.identityEpoch))
    )
      throw Failure.unauthorized()
    if (actor.node !== node) throw Failure.forbidden()
    return actor
  }

  private session(actor: Actor) {
    const taskViews = ['governance.search', 'governance.trace', 'notices.tasks']
    const permissions = this.db.transaction(() =>
      [...this.access!.permissions(actor)].filter(
        (action) =>
          this.access!.tenantChoice(actor, action) ||
          (!taskViews.includes(action) &&
            this.installed.has(action.split('.')[0]) &&
            (!action.startsWith('spaces.mode') || this.db.enabled('sp1'))),
      ),
    )
    if (this.installed.has('governance') && permissions.includes('jobs.read')) permissions.push(...taskViews)
    return {
      tenant: actor.tenant,
      actor: actor.actor,
      space: actor.space,
      node: actor.node,
      identityEpoch: actor.identityEpoch,
      permissions: permissions.sort(),
    }
  }

  private async dispatch(request: Request): Promise<Response> {
    const url = new URL(request.url)
    let path = url.pathname
    if (request.method === 'GET' && path === '/api/v1/profile' && !url.search)
      return Response.json({ schemaVersion: 'DB03', backend: 'hono' })
    if (request.method === 'POST' && url.search) throw Failure.invalid()
    if (this.workbench && request.method === 'GET' && !path.startsWith('/api/') && !url.search)
      return this.workbench(path)
    const identity = await this.access?.identity(request)
    if (identity) return identity
    if (request.method === 'GET') {
      const job = /^\/api\/jobs\/([\w-]{1,96})\/events$/.exec(path)?.[1]
      const events = this.routes.get('/api/v1/jobs/events')
      if (job && events)
        return jobEvents(request, job, url.search, async (after, options) =>
          events(await this.authenticate(request), 'jobs.events', {
            jobId: job,
            after_seq: after,
            ...options,
          }),
        )
    }
    if (request.method !== 'POST') throw Failure.invisible()
    if (this.a2a && (path === '/api/v1/a2a/inbound' || path === '/api/v1/a2a/callback'))
      return Response.json(await this.a2a(request))
    const input = parseObject(await payload(request, path))
    if (!this.access) throw Failure.unauthorized()
    if (this.gateway && gatewayPaths.has(path))
      return Response.json(await this.gateway(path, request.headers, input))
    if (path === '/api/action') {
      path = '/api/v1/agents/' + choice(input, 'action', 'agent.save', 'agent.delete').slice(6)
      delete input.action
    } else if (path === '/api/run') path = '/api/v1/agents/trial'
    else if (path === '/api/jobs') path = '/api/v1/jobs/submit'
    else if (
      [
        '/api/v1/jobs/submit',
        '/api/v1/agents/trial',
        '/api/v1/agents/save',
        '/api/v1/agents/delete',
      ].includes(path)
    )
      throw Failure.invisible()
    if (path === '/api/v1/session') {
      const actor = await this.authenticate(request)
      shape(input)
      return Response.json(this.session(actor))
    }
    if (path === '/api/v1/agents/trialReceipt' && this.routes.has('/api/v1/agents/trial'))
      return Response.json(this.trials.confirm(await this.authenticate(request), input))
    const handler = this.routes.get(path)
    if (!handler) throw Failure.invisible()
    const operation = path.slice('/api/v1/'.length).replaceAll('/', '.')
    const node =
      operation.startsWith('runtime.') && this.nodeOperations.has(operation.slice('runtime.'.length))
    const actor = await this.authenticate(request, node)
    const result = await handler(actor, operation, input)
    if (operation === 'agents.trial' && typeof result === 'function')
      return this.trials.serve(request, actor, result as TrialCall)
    return Response.json(result)
  }

  async respond(request: Request) {
    try {
      return await this.dispatch(request)
    } catch (error) {
      const failure = error instanceof Failure ? error : Failure.unavailable()
      const response = Response.json({ code: failure.code }, { status: failure.status })
      if (
        failure.status === 401 &&
        request.method === 'POST' &&
        new URL(request.url).pathname === '/api/v1/session'
      ) {
        const hint = this.access?.loginHint(request)
        if (hint !== undefined) response.headers.set('X-Mira-Requires-Tenant', String(hint))
      }
      return response
    }
  }
}
