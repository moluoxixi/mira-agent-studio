import { randomUUID } from 'node:crypto'
import {
  type Actor,
  type ActiveSource,
  Deployment,
  type Session,
  type Source,
  Failure,
  errorCode,
  requireThat,
  id,
  positive,
  shape,
  hash,
  originHash,
  scopeHashes,
  mode,
} from './access.ts'
import { PlatformDatabase, type Binding } from './database.ts'
import { browsePage, probe, search, packages, type Hit } from './providers/index.ts'

type RequestScope = {
  header: string
  identity: Actor
  signal: AbortSignal
  runId?: string
  verifyRun?: () => void
}
type UpstreamCall = {
  row: Binding
  runId?: string
  source: ActiveSource
  grant: string
  retrievalId: string
  timeout: number
}

function original(row: Binding) {
  return {
    state: 'ready',
    revision: 1,
    provider: row.product,
    bindingId: row.binding_id,
    sourceId: row.initial_source_id,
  }
}
function sameActor(a: Actor, b: Actor) {
  return a.actor === b.actor && a.team === b.team && a.tenant === b.tenant
}

export class TenantKnowledge {
  readonly db: PlatformDatabase
  readonly config: Deployment
  readonly #binding = new Map<string, Promise<unknown>>()
  constructor(db: PlatformDatabase, config: Deployment) {
    this.db = db
    this.config = config
  }

  session(header: string | undefined) {
    const session = this.config.authenticate(header)
    this.db.transaction(() => this.db.authorize(session.identity))
    return session
  }
  async execute(
    header: string | undefined,
    op: string,
    body: unknown,
    signal: AbortSignal,
  ): Promise<unknown> {
    const session = this.session(header)
    const u = session.identity
    const ctx: RequestScope = { header: header!, identity: u, signal }
    try {
      switch (op) {
        case 'session':
          shape(body)
          return { backend: 'nest', ...u }
        case 'status':
          shape(body)
          return this.db.transaction(() => this.status(this.reload(ctx)))
        case 'catalog':
          requireThat(u.admin, 'FORBIDDEN')
          shape(body)
          return this.db.transaction(() => {
            const refreshed = this.reload(ctx, 'admin')
            const bound = this.db.current(u.tenant)
            requireThat(!bound || bound.owner_team === u.team, 'FORBIDDEN')
            const providers = packages().filter((p) => this.db.enabled(p))
            const sources = Array.from(refreshed.sources.values())
              .filter((s) => this.available(s) && (!bound || this.sameSource(bound, s)))
              .map((s) => ({ sourceId: s.id, provider: s.provider }))
              .sort((a, b) => (a.sourceId < b.sourceId ? -1 : 1))
            return { providers, sources }
          })
        case 'probe':
        case 'bind':
        case 'repair': {
          requireThat(u.admin, 'FORBIDDEN')
          const confirming =
            op !== 'probe' && body !== null && typeof body === 'object' && Object.hasOwn(body, 'confirmation')
          shape(
            body,
            'sourceId',
            ...(op === 'bind' ? ['requestId'] : op === 'repair' ? ['revision'] : []),
            ...(confirming ? ['confirmation'] : []),
          )
          const confirmation = confirming ? id(body.confirmation) : undefined
          requireThat(!confirmation || /^[a-f0-9]{64}$/.test(confirmation))
          const sourceId = id(body.sourceId)
          if (op === 'bind') {
            const requestId = id(body.requestId)
            // Queue only first-activation attempts for this tenant. An active query
            // must never prevent an administrator from disabling the connector.
            const previous = this.#binding.get(u.tenant)
            const work = (previous ?? Promise.resolve())
              .catch(() => {})
              .then(() => this.manage(ctx, 'bind', sourceId, requestId, undefined, confirmation))
            this.#binding.set(u.tenant, work)
            try {
              return await work
            } finally {
              if (this.#binding.get(u.tenant) === work) this.#binding.delete(u.tenant)
            }
          }
          return await this.manage(
            ctx,
            op,
            sourceId,
            randomUUID(),
            op === 'repair' ? positive(body.revision) : undefined,
            confirmation,
          )
        }
        case 'disable': {
          requireThat(u.admin, 'FORBIDDEN')
          shape(body, 'revision')
          const rev = positive(body.revision)
          return this.db.transaction(() => {
            const refreshed = this.reload(ctx, 'admin')
            const row = this.db.current(u.tenant)
            requireThat(row, 'CAPABILITY_UNAVAILABLE')
            requireThat(row.owner_team === u.team, 'FORBIDDEN')
            requireThat(this.db.run('disable', Date.now(), u.tenant, rev) === 1, 'RECONFIRM_REQUIRED')
            this.db.audit(u, op, 'allowed', row.binding_id, randomUUID(), row.proof_ref, rev, rev + 1)
            return this.status(refreshed)
          })
        }
        case 'search': {
          requireThat(u.read, 'FORBIDDEN')
          const versioned = !!body && typeof body === 'object' && Object.hasOwn(body, 'expectedRevision')
          shape(body, 'query', ...(versioned ? ['expectedRevision'] : []))
          const expected = versioned ? positive(body.expectedRevision) : undefined
          requireThat(typeof body.query === 'string' && !/[\u0000\uD800-\uDFFF]/u.test(body.query))
          const query = body.query.trim()
          requireThat(query.length > 0 && [...query].length <= 5000)
          return await this.query(ctx, query, expected)
        }
        case 'documents':
        case 'chunks': {
          requireThat(u.read, 'FORBIDDEN')
          shape(body, 'expectedRevision', 'page', ...(op === 'chunks' ? ['documentId', 'documentPage'] : []))
          const page = positive(body.page)
          const doc =
            op === 'chunks' ? { id: id(body.documentId), page: positive(body.documentPage) } : undefined
          requireThat(page <= 10000 && (!doc || doc.page <= 10000))
          return await this.browse(ctx, op, positive(body.expectedRevision), page, doc)
        }
        case 'citation': {
          requireThat(u.read, 'FORBIDDEN')
          shape(body, 'citationId')
          const key = id(body.citationId)
          return this.db.transaction(() => {
            const binding = this.db.current(u.tenant)
            requireThat(binding && this.ready(this.reload(ctx, 'read'), binding), 'NOT_VISIBLE')
            const grant = this.db.get('allowed', u.tenant, u.team, u.actor, Date.now())
            requireThat(grant, 'NOT_VISIBLE')
            const row = this.db.get('citation', u.tenant, u.team, u.actor, key, grant.grant_id)
            requireThat(
              row && row.cipher_body instanceof Uint8Array && typeof row.digest === 'string',
              'NOT_VISIBLE',
            )
            const result = this.config.open(u, key, row.cipher_body, row.digest)
            this.db.audit(u, op, 'allowed', key, randomUUID(), binding.proof_ref)
            return result
          })
        }
        default:
          throw new Failure('INVALID_REQUEST')
      }
    } catch (err) {
      const code = errorCode(err)
      if (code !== 'INVALID_REQUEST') {
        // No raw query, arbitrary URL, credentials or provider message in events.
        this.db.transaction(() =>
          this.db.audit(
            u,
            op,
            code === 'FORBIDDEN' || code === 'NOT_VISIBLE' ? 'denied' : 'failed',
            'knowledge',
            randomUUID(),
            code,
          ),
        )
      }
      throw err
    }
  }
  private reload(ctx: RequestScope, permission?: 'admin' | 'read') {
    requireThat(!ctx.signal.aborted, 'CAPABILITY_UNAVAILABLE')
    if (ctx.runId) ctx.verifyRun!()
    const fresh = ctx.runId
      ? this.config.principal(ctx.identity.tenant, ctx.identity.team, ctx.identity.actor)
      : this.config.authenticate(ctx.header)
    requireThat(
      sameActor(ctx.identity, fresh.identity) && (!permission || fresh.identity[permission]),
      'FORBIDDEN',
    )
    this.db.authorize(fresh.identity)
    return fresh
  }
  private available(s?: Source): s is ActiveSource {
    return this.config.usable(s) && this.db.enabled(s.provider)
  }
  private sameSource(b: Binding, s: Source) {
    if (b.origin_hash !== originHash(s) || b.product !== s.provider || b.mode !== mode(s)) return false
    const expected = scopeHashes(s)
    const actual = this.db.all('scopes', b.tenant_id)
    return actual.length === expected.length && actual.every((v, i) => v.scope_hash === expected[i])
  }
  private ready(session: Session, b: Binding): ActiveSource | undefined {
    const src = session.sources.get(b.source_id)
    if (
      b.backend !== 'nest' ||
      b.state !== 'ready' ||
      b.connection_state !== 'active' ||
      !this.available(src) ||
      !this.sameSource(b, src)
    )
      return
    if (
      !this.db.get('credentialOwner', src.tenant, this.config.credentialTag(src)) &&
      b.receiver_key === hash(this.config.receiver(src))
    )
      return src
  }
  readyBinding(u: Actor) {
    const session = this.config.principal(u.tenant, u.team, u.actor)
    this.db.authorize(session.identity)
    return this.status(session).state === 'ready'
  }
  private status(session: Session) {
    const b = this.db.current(session.identity.tenant)
    if (!b) return { state: 'unbound', revision: 0 }
    const owner = b.owner_team === session.identity.team
    const permissions = owner ? {} : { canManage: false }
    const source = this.ready(session, b)
    const { tenant, team, actor } = session.identity
    const denied =
      source &&
      session.identity.read &&
      this.db.get('readDenied', tenant, team, hash(tenant, team, actor, b.binding_id), Date.now())
    return {
      ...(denied ? { canSearch: false } : {}),
      ...(session.identity.read && source?.browse && !denied ? { canBrowse: true } : {}),
      ...permissions,
      state: b.state === 'offline' ? 'offline' : source ? 'ready' : 'blocked',
      revision: b.rev,
      provider: b.product,
      bindingId: b.binding_id,
      sourceId: b.source_id,
    }
  }
  private free(s: Source) {
    requireThat(
      !this.db.get('occupied', originHash(s)) &&
        !scopeHashes(s).some((key) => this.db.get('scopeOccupied', key)),
      'SCOPE_CONFLICT',
    )
  }
  private async manage(
    ctx: RequestScope,
    op: 'bind' | 'probe' | 'repair',
    sourceId: string,
    requestId: string,
    revision?: number,
    confirmation?: string,
  ) {
    const u = ctx.identity
    const requestHash = hash(u.team, u.actor, sourceId, ...(confirmation ? [confirmation] : []))
    const plan = this.db.transaction(() => {
      const session = this.reload(ctx, 'admin')
      const row = this.db.current(u.tenant)
      requireThat(!row || row.owner_team === u.team, 'FORBIDDEN')
      if (row?.mode === 'managed') throw new Failure(op === 'bind' ? 'SOURCE_LOCKED' : 'SOURCE_MISMATCH')
      if (op === 'bind' && row) {
        requireThat(row.request_id === requestId, 'SOURCE_LOCKED')
        requireThat(row.request_hash === requestHash, 'SUBMISSION_CONFLICT')
        return { replay: original(row) }
      }
      if (op === 'repair') {
        requireThat(row, 'CAPABILITY_UNAVAILABLE')
        requireThat(row.rev === revision, 'RECONFIRM_REQUIRED')
      }
      const source = session.sources.get(sourceId)
      requireThat(source, 'NOT_VISIBLE')
      requireThat(this.available(source), 'CAPABILITY_UNAVAILABLE')
      requireThat(
        !this.db.get('credentialOwner', source.tenant, this.config.credentialTag(source)),
        'SCOPE_CONFLICT',
      )
      if (confirmation)
        requireThat(confirmation === this.config.confirmation(u, source, row?.rev ?? 0), 'RECONFIRM_REQUIRED')
      if (row) requireThat(this.sameSource(row, source), 'SOURCE_MISMATCH')
      else this.free(source)
      return { source, row, timeout: session.timeoutMs }
    })
    if (plan.replay) return plan.replay
    const { source, row, timeout } = plan
    await probe(this.config.connection(source, timeout), ctx.signal)
    return this.db.transaction(() => {
      const session = this.reload(ctx, 'admin')
      const after = session.sources.get(sourceId)
      requireThat(
        this.available(after) && this.config.receiver(after) === this.config.receiver(source),
        'CAPABILITY_UNAVAILABLE',
      )
      const current = this.db.current(u.tenant)
      requireThat(current?.rev === row?.rev && current?.binding_id === row?.binding_id, 'RECONFIRM_REQUIRED')
      requireThat(
        !this.db.get('credentialOwner', source.tenant, this.config.credentialTag(source)),
        'SCOPE_CONFLICT',
      )
      if (!current) this.free(source)
      else requireThat(this.sameSource(current, source), 'SOURCE_MISMATCH')
      if (op === 'probe') {
        this.db.audit(u, op, 'allowed', sourceId, requestId, source.proof)
        return {
          ok: true,
          sourceId,
          provider: source.provider,
          confirmation: this.config.confirmation(u, source, current?.rev ?? 0),
        }
      }
      const now = Date.now(),
        bindingId = current?.binding_id ?? randomUUID()
      const { tenant, team } = u
      if (!current) {
        this.db.run(
          'bind',
          tenant,
          bindingId,
          requestId,
          requestHash,
          source.provider,
          mode(source),
          team,
          originHash(source),
          source.proof,
          now,
        )
        for (const scope of scopeHashes(source))
          this.db.run('scope', tenant, scope, bindingId, source.proof, now)
        this.db.run('connection', tenant, bindingId, originHash(source), now, now)
      }
      this.db.connectionVersion(this.config, source, bindingId, (current?.conn_rev ?? 0) + 1, now)
      if (!current)
        this.db.run(
          'access',
          tenant,
          bindingId,
          bindingId,
          'nest',
          source.provider,
          mode(source),
          source.proof,
          now,
          now,
        )
      else
        requireThat(this.db.run('repair', source.proof, now, tenant, current.rev) === 1, 'RECONFIRM_REQUIRED')
      const before = current?.rev ?? 0
      this.db.audit(u, op, 'allowed', bindingId, requestId, source.proof, before, before + 1)
      return this.status(session)
    })
  }
  private usage(u: Actor, call: UpstreamCall, result: 'hit' | 'empty' | 'unavailable' | 'withheld') {
    const { row, source, retrievalId } = call
    const now = Date.now()
    this.db.run(
      'use',
      u.tenant,
      u.team,
      retrievalId,
      row.binding_id,
      row.rev,
      u.actor,
      row.connection_id,
      row.conn_rev,
      'nest',
      source.provider,
      'query',
      result,
      source.proof,
      now,
      now,
      call.runId ?? null,
    )
  }
  // Only a previously authenticated node with a verified job may enter this path.
  async forRun(u: Actor, runId: string, query: string, signal: AbortSignal, verifyRun: () => void) {
    return this.query({ identity: u, header: '', signal, runId, verifyRun }, query.trim())
  }
  readForRun(u: Actor, key: string) {
    const session = this.config.principal(u.tenant, u.team, u.actor)
    this.db.authorize(session.identity)
    requireThat(session.identity.read, 'FORBIDDEN')
    const binding = this.db.current(u.tenant)
    requireThat(binding && this.ready(session, binding), 'NOT_VISIBLE')
    const grant = this.db.get('allowed', u.tenant, u.team, u.actor, Date.now())
    requireThat(grant, 'NOT_VISIBLE')
    const row = this.db.get('citation', u.tenant, u.team, u.actor, key, grant.grant_id)
    requireThat(row?.cipher_body instanceof Uint8Array && typeof row.digest === 'string', 'NOT_VISIBLE')
    return this.config.open(u, key, row.cipher_body, row.digest)
  }
  private planRead(ctx: RequestScope, expected?: number, browse = false) {
    const u = ctx.identity
    return this.db.transaction(() => {
      const session = this.reload(ctx, 'read')
      const row = this.db.current(u.tenant)
      requireThat(row, 'CAPABILITY_UNAVAILABLE')
      requireThat(expected === undefined || row.rev === expected, 'RECONFIRM_REQUIRED')
      const source = this.ready(session, row)
      requireThat(source, 'CAPABILITY_UNAVAILABLE')
      if (browse) requireThat(source.browse, 'FORBIDDEN')
      const now = Date.now()
      const grant = hash(u.tenant, u.team, u.actor, row.binding_id)
      this.db.run('grantRead', u.tenant, u.team, grant, row.binding_id, u.actor, source.proof, now, now)
      requireThat(this.db.get('allowed', u.tenant, u.team, u.actor, now)?.grant_id === grant, 'FORBIDDEN')
      return { row, source, grant, retrievalId: randomUUID(), timeout: session.timeoutMs, runId: ctx.runId }
    })
  }
  private async browse(
    ctx: RequestScope,
    op: string,
    expected: number,
    page: number,
    doc?: { id: string; page: number },
  ) {
    const { row, source, grant, timeout, retrievalId } = this.planRead(ctx, expected, true)
    const u = ctx.identity,
      connection = this.config.connection(source, timeout)
    const verify = (deliver = false) =>
      this.db.transaction(() => {
        const session = this.reload(ctx, 'read')
        const current = this.db.current(u.tenant)
        requireThat(
          current && current.binding_id === row.binding_id && current.rev === expected,
          'RECONFIRM_REQUIRED',
        )
        const active = this.ready(session, current)
        requireThat(
          active?.browse && this.config.receiver(active) === this.config.receiver(source),
          'CAPABILITY_UNAVAILABLE',
        )
        requireThat(
          this.db.get('allowed', u.tenant, u.team, u.actor, Date.now())?.grant_id === grant,
          'FORBIDDEN',
        )
        if (deliver) this.db.audit(u, op, 'allowed', row.binding_id, retrievalId, source.proof)
      })
    let result = await browsePage(connection, ctx.signal, doc?.page ?? page)
    if (doc) {
      verify()
      requireThat(
        result.items.some((item) => item.id === doc.id && 'ready' in item && item.ready),
        'NOT_VISIBLE',
      )
      result = await browsePage(connection, ctx.signal, page, doc.id)
    }
    verify(true)
    return result
  }
  private async query(ctx: RequestScope, query: string, expected?: number) {
    const u = ctx.identity
    const call = this.planRead(ctx, expected)
    let hits: Hit[] | undefined
    try {
      hits = await search(this.config.connection(call.source, call.timeout), query, ctx.signal)
      return this.db.transaction(() => this.deliver(ctx, call, hits!))
    } catch (err) {
      this.db.transaction(() => this.usage(u, call, hits ? 'withheld' : 'unavailable'))
      throw err
    }
  }
  private deliver(ctx: RequestScope, call: UpstreamCall, hits: Hit[]) {
    const u = ctx.identity
    const { row, grant, retrievalId } = call
    const session = this.reload(ctx, 'read')
    const b = this.db.current(u.tenant)
    requireThat(
      b && b.binding_id === row.binding_id && b.rev === row.rev && this.ready(session, b),
      'CAPABILITY_UNAVAILABLE',
    )
    const now = Date.now()
    requireThat(this.db.get('allowed', u.tenant, u.team, u.actor, now)?.grant_id === grant, 'FORBIDDEN')
    this.usage(u, call, hits.length ? 'hit' : 'empty')
    const items = hits.map((hit, i) => {
      const citationId = randomUUID()
      const item = { citationId, ...hit }
      const sealed = this.config.seal(u, citationId, item)
      this.db.run(
        'excerpt',
        u.tenant,
        u.team,
        citationId,
        sealed.digest,
        sealed.size,
        this.config.keyName,
        sealed.blob,
        now,
        now,
      )
      this.db.run(
        'cite',
        u.tenant,
        u.team,
        retrievalId,
        i + 1,
        hash(hit.documentId, hit.chunkId),
        citationId,
        grant,
        now,
      )
      return item
    })
    this.db.audit(u, 'search', 'allowed', row.binding_id, retrievalId, row.proof_ref)
    return { items }
  }
}
