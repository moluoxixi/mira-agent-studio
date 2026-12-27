import { gatewayQueries } from './repository.generated.ts'
import { ZodError } from 'zod'
import { Denied, ensure, seconds, sha } from '../../shared/src/authority.ts'
import { type Policy, type Principal, writes, windowSeconds } from './config.ts'
import { Journal } from './journal.ts'
import { Authority, Deferred } from './provider.ts'
import { ReadRotation } from './rotation.ts'
import { adapters } from './adapters.ts'
import { FirstUse, type Ticket, type Pending } from './first-use.ts'
export type Material = Pending & { source: string }

type Group = {
  actor: string
  client: string
  authority: string
  members: Set<() => boolean>
  invalid: boolean
  result?: Promise<Ticket | undefined>
}
export class Credentials {
  readonly journal: Journal
  readonly authority: Authority
  readonly first: FirstUse
  readonly rotation?: ReadRotation
  private readonly cache = new Map<
    string,
    Pick<Principal, 'actor' | 'client' | 'authority'> & { ticket: Ticket }
  >()
  private readonly inflight = new Map<string, Group>()
  private readonly backoff = new Map<string, number>()
  private active = 0
  constructor(journal: Journal, authority: Authority) {
    this.journal = journal
    this.authority = authority
    this.first = new FirstUse(journal)
    if (journal.cfg.sharedVault?.rotateReads) this.rotation = new ReadRotation(this.first.db!, journal)
  }
  reject(token: string) {
    this.journal.block(token)
    this.authority.invalidateEvidence()
    for (const [k, item] of this.cache) if (item.ticket.token === token) this.cache.delete(k)
  }
  invalidate(actor: string, client?: string, authority?: string) {
    this.authority.invalidateEvidence()
    for (const group of this.inflight.values())
      if (
        group.actor === actor &&
        (!client || group.client === client) &&
        (!authority || group.authority === authority)
      )
        group.invalid = true
    for (const [key, entry] of this.cache) {
      if (
        entry.actor === actor &&
        (!client || entry.client === client) &&
        (!authority || entry.authority === authority)
      )
        this.cache.delete(key)
    }
  }
  async verify(
    token: string,
    actor: string,
    mode: string,
    action: string,
    app?: string,
    reuse = false,
    duty?: Principal['duty'],
    evidence?: { scope: string; seconds: number },
  ) {
    const cfg = this.journal.cfg
    const client = mode === 'machine' ? cfg.screen! : mode === 'reconcile' ? cfg.reconciler! : cfg.downstream
    const machine = mode === 'machine' || mode === 'reconcile'
    const { claims, deadline } = evidence?.seconds
      ? await this.authority.forDispatch(
          token,
          evidence.scope,
          evidence.seconds,
          Number(gatewayQueries(this.journal.db).getAuthorityN({})?.n),
        )
      : { claims: await this.authority.inspect(token, cfg.resource), deadline: Infinity }
    // A supplied stable number does not replace the subject binding.
    // Pairwise identifiers must have an approved mapping in this installation.
    const mapped = machine
      ? (!claims.sub || claims.sub === client.id) && (!claims.actor_id || claims.actor_id === client.id)
      : cfg.subjects.some((s) => s.sub === claims.sub && s.actor === actor) &&
        (claims.actor_id ?? claims.sub) === actor
    ensure(
      claims.client_id === client.id &&
        claims.scope === action &&
        claims.exp > seconds() + 5 &&
        mapped &&
        (!app || !claims.origin_client || claims.origin_client === app),
      403,
      'credential_mismatch',
    )
    ensure(
      !gatewayQueries(this.journal.db).hasBlockedByIdForVerify({ id: sha(token) }),
      403,
      'credential_revoked',
    )
    ensure(
      duty
        ? claims.origin_client === app &&
            claims.custody_id === duty.assignment &&
            claims.assigned_mode === mode &&
            claims.assigned_position === duty.position &&
            claims.assigned_team === duty.team &&
            claims.assigned_sku === duty.sku
        : !claims.assigned_position && !claims.assigned_mode && !claims.assigned_team && !claims.assigned_sku,
      403,
      'credential_mismatch',
    )
    if (reuse)
      ensure(claims.transaction_reuse === true && claims.origin_client === app, 403, 'reuse_not_permitted')
    return Math.min(claims.exp - 5, deadline / 1000)
  }
  private async obtain(p: Principal, r: Policy, domain: string, live: () => boolean) {
    ensure(r.adapter !== 'oauth')
    this.journal.measure('resolution')
    const { token, deadline } = await adapters[r.adapter]({ authority: this.authority, p, r, live })
    ensure(live(), 409, 'cancelled')
    const expires = Math.min(
      deadline,
      await this.verify(token, p.actor, p.mode, r.action, p.application, r.writeReuse, p.duty),
    )
    return { token, domain, expires, until: Math.min(expires, seconds() + windowSeconds(r)) }
  }
  private remember(ticket: Ticket, r: Policy, p: Principal) {
    if ((!writes(r.action) || r.writeReuse) && windowSeconds(r) > 0 && ticket.until > seconds()) {
      if (this.cache.size >= 2048) this.cache.delete(this.cache.keys().next().value!)
      this.cache.set(ticket.domain, { ticket, actor: p.actor, client: p.client, authority: p.authority })
    }
  }
  async resolve(
    p: Principal,
    r: Policy,
    domain: string,
    version: number,
    first?: string,
    aborted?: () => boolean,
    call?: string,
    generation?: string,
  ): Promise<Material | undefined> {
    ensure(!aborted?.(), 409, 'cancelled')
    this.journal.valid(p, version)
    const ready = first ? this.first.take(first) : undefined
    const cached = this.cache.get(domain)?.ticket
    if (!first && windowSeconds(r) && cached && cached.until > seconds()) {
      try {
        this.journal.valid(p, version, cached.token)
        return { ...cached, source: 'hit' }
      } catch (e) {
        this.cache.delete(domain)
        throw e
      }
    }
    if (ready) {
      ensure(ready.domain === domain && ready.expires > seconds(), 409, 'credential_mismatch')
      ready.until = Math.min(ready.expires, seconds() + windowSeconds(r))
      this.journal.valid(p, version, ready.token)
      if (ready.renewal)
        ensure(!!r.refreshSeconds && ready.renewal.expires > seconds(), 403, 'rotation_expired')
      this.remember({ token: ready.token, domain, expires: ready.expires, until: ready.until }, r, p)
      return { ...ready, source: 'first' }
    }
    const rotating = r.adapter === 'oauth'
    if (rotating && (first || !r.refreshSeconds || !this.rotation)) return
    // Refresh generations are serialized even when ordinary cache coalescing
    // is off. A zero-window follower must get a retry status, never consent.
    const combine = rotating || (r.coalesceReads && p.channel !== 'reconcile' && !writes(r.action))
    const prior = combine ? this.inflight.get(domain) : undefined
    const liveGroup = (group: Group) => !group.invalid && [...group.members].some((active) => active())
    const other = prior && liveGroup(prior) ? prior : undefined
    const cfg = this.journal.cfg
    const until = this.backoff.get(domain)
    if (until) {
      ensure(Date.now() >= until, 429, 'resolution_throttled')
      this.backoff.delete(domain)
    }
    if (other) ensure(other.members.size < cfg.maxWaiters, 429, 'resolution_busy')
    else ensure(this.active < cfg.maxResolutions, 429, 'resolution_busy')
    const group: Group = other ?? {
      actor: p.actor,
      client: p.client,
      authority: p.authority,
      members: new Set(),
      invalid: false,
    }
    const member = () => !aborted?.()
    group.members.add(member)
    if (!other) {
      if (combine) this.inflight.set(domain, group)
      this.active++
      const live = () => liveGroup(group)
      group.result = Promise.resolve()
        .then(async () => {
          ensure(live(), 409, 'cancelled')
          if (!rotating) return this.obtain(p, r, domain, live)
          const fresh = await this.rotation!.rotate(p, version, domain, async (refresh_token) => {
            const cfg = this.journal.cfg
            this.journal.measure('resolution')
            const response = await this.authority.token(cfg.downstream, {
              grant_type: 'refresh_token',
              refresh_token,
              resource: cfg.resource,
              scope: r.action,
            })
            ensure(
              response.refresh_token &&
                response.refresh_token !== refresh_token &&
                (!('scope' in response) || response.scope === r.action),
              403,
              'rotation_mismatch',
            )
            const expires = await this.verify(response.access_token, p.actor, p.mode, r.action, p.application)
            return { token: response.access_token, expires, next: response.refresh_token }
          })
          if (!fresh) return
          this.journal.valid(p, version, fresh.token)
          return { ...fresh, domain, until: Math.min(fresh.expires, seconds() + windowSeconds(r)) }
        })
        .catch((error) => {
          if (error instanceof Deferred) {
            if (this.backoff.size >= 2048) this.backoff.delete(this.backoff.keys().next().value!)
            this.backoff.set(domain, error.until)
          }
          throw error
        })
        .finally(() => {
          this.active--
          if (this.inflight.get(domain) === group) this.inflight.delete(domain)
        })
    }
    try {
      const t = await group.result!
      ensure(member() && !group.invalid, 409, 'cancelled')
      if (!t) return
      if (other && rotating) ensure(t.until > seconds(), 409, 'refresh_busy')
      this.journal.valid(p, version, t.token)
      if (call) this.journal.checkBinding(call, generation)
      this.remember(t, r, p)
      return { ...t, source: other ? 'merged' : rotating ? 'refresh' : r.adapter }
    } finally {
      group.members.delete(member)
    }
  }
  close() {
    this.cache.clear()
    for (const group of this.inflight.values()) group.invalid = true
    this.backoff.clear()
    this.first.close()
  }
}
export function authorityError(e: unknown) {
  // Only called around credential resolution and verification. Invalid upstream
  // data is a tool failure, not an instruction to edit valid business inputs.
  if (
    e instanceof Denied &&
    ['refresh_unknown', 'refresh_busy', 'resolution_busy', 'resolution_throttled', 'cancelled'].includes(
      e.message,
    )
  )
    return e
  if (e instanceof ZodError) return new Denied(502, 'target_authorization_unavailable')
  return e instanceof Denied
    ? new Denied(e.status === 401 ? 403 : e.status, 'target_authorization_unavailable')
    : e
}
