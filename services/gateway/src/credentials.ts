import { ZodError } from 'zod'
import { Denied, ensure, seconds, sha } from '../../shared/src/authority.ts'
import { type Policy, type Principal, writes } from './config.ts'
import { Journal } from './journal.ts'
import { Authority } from './provider.ts'
import { ReadRotation } from './rotation.ts'
import { adapters } from './adapters.ts'
import { FirstUse, type Ticket, type Pending } from './first-use.ts'
export type Material = Pending & { source: string }

export class Credentials {
  readonly journal: Journal
  readonly authority: Authority
  readonly first: FirstUse
  readonly rotation?: ReadRotation
  private readonly cache = new Map<
    string,
    Pick<Principal, 'actor' | 'client' | 'authority'> & { ticket: Ticket }
  >()
  private readonly inflight = new Map<string, Promise<Ticket>>()
  constructor(journal: Journal, authority: Authority) {
    this.journal = journal
    this.authority = authority
    this.first = new FirstUse(journal)
    if (journal.cfg.sharedVault?.rotateReads) this.rotation = new ReadRotation(this.first.db!, journal)
  }
  reject(token: string) {
    this.journal.block(token)
    for (const [k, item] of this.cache) if (item.ticket.token === token) this.cache.delete(k)
  }
  invalidate(actor: string, client?: string, authority?: string) {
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
  ) {
    const cfg = this.journal.cfg
    const client = mode === 'machine' ? cfg.screen! : mode === 'reconcile' ? cfg.reconciler! : cfg.downstream
    const machine = mode === 'machine' || mode === 'reconcile'
    const claims = await this.authority.inspect(token, cfg.resource)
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
      !this.journal.db.prepare('SELECT 1 FROM blocked WHERE id=?').get(sha(token)),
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
    return claims.exp - 5
  }
  private async obtain(p: Principal, r: Policy, domain: string) {
    ensure(r.adapter !== 'oauth')
    const { token, deadline } = await adapters[r.adapter]({ authority: this.authority, p, r })
    const expires = Math.min(
      deadline,
      await this.verify(token, p.actor, p.mode, r.action, p.application, r.writeReuse, p.duty),
    )
    return { token, domain, expires, until: Math.min(expires, seconds() + r.cache) }
  }
  private remember(ticket: Ticket, r: Policy, p: Principal) {
    if ((!writes(r.action) || r.writeReuse) && r.cache > 0 && ticket.until > seconds()) {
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
  ): Promise<Material | undefined> {
    this.journal.valid(p, version)
    const ready = first ? this.first.take(first) : undefined
    const cached = this.cache.get(domain)?.ticket
    if (!first && r.cache && cached && cached.until > seconds()) {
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
      ready.until = Math.min(ready.expires, seconds() + r.cache)
      this.journal.valid(p, version, ready.token)
      if (ready.renewal)
        ensure(!!r.refreshSeconds && ready.renewal.expires > seconds(), 403, 'rotation_expired')
      this.remember({ token: ready.token, domain, expires: ready.expires, until: ready.until }, r, p)
      return { ...ready, source: 'first' }
    }
    if (r.adapter === 'oauth') {
      if (first || !r.refreshSeconds || !this.rotation) return
      const fresh = await this.rotation.rotate(p, version, domain, async (refresh_token) => {
        const cfg = this.journal.cfg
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
      const ticket = { ...fresh, domain, until: Math.min(fresh.expires, seconds() + r.cache) }
      this.remember(ticket, r, p)
      return { ...ticket, source: 'refresh' }
    }
    const other = r.merge ? this.inflight.get(domain) : undefined
    const work = other ?? this.obtain(p, r, domain)
    if (!other && r.merge) this.inflight.set(domain, work)
    try {
      const t = await work
      this.journal.valid(p, version, t.token)
      this.remember(t, r, p)
      return { ...t, source: other ? 'merged' : r.adapter }
    } finally {
      if (!other && r.merge) this.inflight.delete(domain)
    }
  }
  close() {
    this.cache.clear()
    this.first.close()
  }
}
export function authorityError(e: unknown) {
  // Only called around credential resolution and verification. Invalid upstream
  // data is a tool failure, not an instruction to edit valid business inputs.
  if (e instanceof ZodError) return new Denied(502, 'target_authorization_unavailable')
  return e instanceof Denied
    ? new Denied(e.status === 401 ? 403 : e.status, 'target_authorization_unavailable')
    : e
}
