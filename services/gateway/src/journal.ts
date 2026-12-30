import {
  guardHistory,
  hasHistoryGuards,
  hasHistoryRevision,
  hasExpiryIndexes,
  hasOutboxTickets,
  indexExpiries,
  installJournal,
  installOutboxTickets,
} from './schema.ts'
import { gatewayQueries } from './repository.generated.ts'
import { hasOnboarding, installOnboarding } from './onboarding-schema.ts'
import { join } from 'node:path'
import { mkdirSync } from 'node:fs'
import { FencedDatabase, ensure, sha, seconds, secret, id } from '../../shared/src/authority.ts'
import {
  config,
  domain,
  owner,
  policy,
  packageHash,
  rules,
  validate,
  toolRules,
  validateTools,
  tools,
  writes,
  type Config,
  type Action,
  type Principal,
  type Policy,
} from './config.ts'
import { z } from 'zod'
import { closeWaiting, queueCleanup } from './first-cleanup.ts'

export interface Order {
  operation: string
  owner: string
  action: Action
  business: string
  digest: string
  status: string
  revision: number
  intent: number
  fact: string | null
  origin: string | null
}
export interface Interaction {
  id: string
  call: string
  domain: string
  owner: string
  display: string
  actor: string
  action: Action
  redirect: string
  state: string
  revision: number
  round: number
  expires: number
  operation: string | null
  digest: string
  kind: string
  authorization: string
}
export const reference = z.strictObject({
  interactionId: id,
  interactionRevision: z.int().positive(),
  stateRevision: z.int().positive(),
  command: id,
})
export type Reference = z.infer<typeof reference>
export const terminal = (s: string) => ['done', 'rejected', 'denied', 'cancelled'].includes(s)
export function registrationDigest(cfg: Config) {
  const { folder, guard, sharedVault, ...registered } = cfg
  return sha(
    JSON.stringify({ ...registered, vault: sharedVault?.key, rotateReads: sharedVault?.rotateReads }),
  )
}
export class Journal extends FencedDatabase {
  readonly cfg: Config
  private readonly registered?: string
  private readonly generations = new Map<
    string,
    {
      head: number
      revision: number
      digest: string
      rule: string
      since: number
    }
  >()
  constructor(cfg: Config, create = false) {
    super(join(cfg.folder, 'gateway.sqlite'), cfg.guard, create)
    this.cfg = cfg
    if (create)
      this.write(() => {
        installJournal(this.db)
        installOnboarding(this.db)
        gatewayQueries(this.db).addRegistration({ digest: registrationDigest(cfg), tenant: cfg.tenant })
        const initialTools = JSON.stringify(validateTools(cfg, cfg.tools ?? toolRules(cfg)))
        gatewayQueries(this.db).addToolRevisions({
          rules: initialTools,
          digest: sha(initialTools),
          created: seconds(),
        })
        const now = Date.now()
        for (const app of cfg.applications)
          gatewayQueries(this.db).addExternalGrants({
            client: app.actor,
            validFrom: now,
            expiresMs: now + cfg.externalDays * 86400000,
            dailyLimit: cfg.quota,
          })
        const first = JSON.stringify(validate(cfg, cfg.policy ?? rules(cfg)))
        gatewayQueries(this.db).addPolicies({ rules: first, digest: sha(first), created: seconds() })
      })
    this.registered = registrationDigest(cfg)
    try {
      this.check()
      if (!hasOnboarding(this.db)) this.write(() => installOnboarding(this.db))
      if (!hasHistoryGuards(this.db)) this.write(() => guardHistory(this.db))
      ensure(hasHistoryRevision(this.db), 503, 'policy_unavailable')
      if (!hasExpiryIndexes(this.db)) this.write(() => indexExpiries(this.db))
      if (cfg.installations.some((app) => app.notify && app.receiptIds) && !hasOutboxTickets(this.db))
        this.write(() => installOutboxTickets(this.db))
    } catch (e) {
      this.db.close()
      throw e
    }
  }
  override check() {
    super.check()
    // The base constructor verifies its independent witness before assignment.
    // Every subsequent write verifies the registered trust inside its transaction.
    if (this.registered)
      ensure(
        gatewayQueries(this.db).hasRegistrationByDigest({ digest: this.registered }),
        503,
        'deployment_changed',
      )
  }
  measure(kind: string) {
    this.write(() => this.audit('measurement', kind))
  }
  audit(kind: string, correlation: string, detail?: string) {
    gatewayQueries(this.db).addAuditForAudit({ at: Date.now(), kind, correlation, detail: detail ?? null })
  }
  // Recovery from a changed bundle is restricted to the policy reviewers.
  // Never let an operator replace a damaged or invalid approved snapshot.
  published() {
    const row = gatewayQueries(this.db).getPoliciesByApprover({})
    ensure(row && row.digest === sha(String(row.rules)), 503, 'policy_unavailable')
    const rules = z.array(policy).parse(JSON.parse(String(row.rules)))
    const current = rules.map((r) => ({ ...r, digest: packageHash(r.adapter) }))
    validate(this.cfg, current)
    return {
      version: Number(row.version),
      rules,
      upgradeRequired: rules.some((r, i) => current[i].digest !== r.digest),
    }
  }
  openings() {
    const entry = gatewayQueries(this.db).getToolRevisionsByApprover({})
    ensure(entry && entry.digest === sha(String(entry.rules)), 503, 'tools_unavailable')
    return {
      toolVersion: Number(entry.version),
      tools: validateTools(this.cfg, JSON.parse(String(entry.rules))),
    }
  }
  purchasingGeneration(installation: string) {
    ensure(
      this.openings().tools.some(
        (rule) =>
          rule.tool === 'purchase_fulfillment' &&
          rule.mode === 'user' &&
          rule.version === 1 &&
          rule.enabled &&
          rule.clients.includes(installation),
      ),
      403,
      'not_authorized',
    )
    return this.generation('user', 'purchase_fulfillment', true, installation)
  }
  requireTool(p: Principal, action: Action, name?: string) {
    const tool = tools.find((t) => t.action === action && (!name || t.name === name))
    const { tools: allowed, toolVersion } = this.openings()
    ensure(
      tool &&
        p.actions.includes(action) &&
        allowed.some(
          (x) => x.tool === tool.name && x.mode === p.mode && x.enabled && x.clients.includes(p.application),
        ),
      403,
      'not_authorized',
    )
    return { name: tool.name, toolVersion }
  }
  receiptFields(p: Principal) {
    const { version } = this.rule(p, 'stock.receipt')
    this.valid(p, version)
    const opening = this.openings().tools.find((x) => x.mode === p.mode && x.tool === 'get_outbound')
    ensure(
      opening?.enabled && !opening.lookupOnly && opening.clients.includes(p.application),
      403,
      'not_authorized',
    )
    return opening.fields
  }
  // Snapshot numbers order proposals globally. Only changes to this specific
  // approved contract advance its reuse generation or invalidate its waiters.
  generation(mode: string, selector: string, tool: boolean, client?: string) {
    const key = JSON.stringify([tool, mode, selector, client])
    const prior = this.generations.get(key)
    const history = tool
      ? gatewayQueries(this.db).scanToolRevisionsByApprover({})
      : gatewayQueries(this.db).scanPoliciesByApprover({})
    let head: { version: number; digest: string; revision: number } | undefined
    let current: string | undefined,
      version = 0
    for (const row of history) {
      ensure(row.digest === sha(String(row.rules)), 503, 'policy_unavailable')
      head ??= row
      // Reuse only the verified suffix of this exact history, never a grant decision.
      if (
        prior &&
        prior.revision === row.revision &&
        prior.head === row.version &&
        prior.digest === row.digest
      ) {
        if (!current) return prior.since
        if (current === prior.rule) version = prior.since
        break
      }
      const raw = JSON.parse(String(row.rules))
      const binding = tool
        ? validateTools(this.cfg, raw).find((x) => x.mode === mode && x.tool === selector)
        : z
            .array(policy)
            .parse(raw)
            .find((x) => x.mode === mode && x.action === selector)
      if (!binding) break
      const digest = sha(
        JSON.stringify(
          'clients' in binding && client
            ? { ...binding, clients: binding.clients.includes(client) }
            : binding,
        ),
      )
      if (current && current !== digest) break
      current = digest
      version = Number(row.version)
    }
    if (!head) ensure(hasHistoryRevision(this.db), 503, 'policy_unavailable')
    ensure(version && head && current, 403, 'not_authorized')
    // Never publish a checkpoint derived from a transaction that can still roll back.
    if (!this.db.isTransaction) {
      if (this.generations.size >= 256 && !prior) this.generations.clear()
      this.generations.set(key, {
        head: head.version,
        digest: head.digest,
        revision: head.revision,
        rule: current,
        since: version,
      })
    }
    return version
  }
  scope(p: Principal, rule: Policy, name: string) {
    return domain(
      this.cfg,
      p,
      rule,
      this.generation(p.mode, rule.action, false),
      name,
      rule.reuseMode === 'A' ? this.generation(p.mode, name, true, p.application) : undefined,
    )
  }
  checkBinding(call: string, generation?: string) {
    const binding = gatewayQueries(this.db).getCallToolsByCall({ call })
    ensure(binding, 409, 'tool_changed')
    if (generation) ensure(binding.generation === generation, 409, 'stale_attempt')
    const current = this.openings()
    ensure(
      current.tools.some(
        (r) =>
          r.tool === binding.tool &&
          r.mode === binding.mode &&
          r.enabled &&
          r.clients.includes(String(binding.client)),
      ),
      403,
      'not_authorized',
    )
    if (binding.version !== current.toolVersion)
      ensure(
        Number(binding.version) >=
          this.generation(String(binding.mode), String(binding.tool), true, String(binding.client)),
        409,
        'tool_changed',
      )
    if (binding.policy !== this.active().version)
      ensure(
        Number(binding.policy) >= this.generation(String(binding.mode), String(binding.action), false),
        409,
        'policy_changed',
      )
  }
  readStatus(p: Principal, call: string, digest: string) {
    const old = gatewayQueries(this.db).getCallsById({ id: call })
    if (!old) return
    ensure(
      old.owner === owner(this.cfg, p) &&
        old.origin === 'external' &&
        old.action === 'stock.read' &&
        old.digest === digest,
      409,
      'business_conflict',
    )
    this.checkBinding(call)
    if (old.state === 'retryable') return
    return { status: String(old.state) }
  }
  private external(p: Principal) {
    const now = Date.now()
    const grant = gatewayQueries(this.db).getExternalGrantsByClient({ client: p.application, validFrom: now })
    ensure(grant, 403, 'application_grant_expired')
    return Number(grant.daily_limit)
  }
  // A reservation is per application grant, shared by its users and replicas.
  // Waits never hold a reservation. A sent claim, including an unknown outcome,
  // cannot be released by the caller or by the expired-reservation sweep.
  reserve(call: string, p: Principal) {
    if (p.channel !== 'external') return
    const now = Date.now(),
      day = Math.floor(now / 86400000)
    gatewayQueries(this.db).removeExternalUsageBySent({ deadline: now })
    const count = gatewayQueries(this.db).getExternalUsageNByClientDay({ client: p.application, day })
    ensure(Number(count?.n) < this.external(p), 429, 'quota_exhausted')
    gatewayQueries(this.db).addExternalUsage({ call, client: p.application, day, deadline: now + 60000 })
  }
  release(call: string) {
    gatewayQueries(this.db).removeExternalUsageByCallSent({ call })
  }
  charge(call: string, p: Principal) {
    if (p.channel !== 'external') return
    const now = Date.now(),
      day = Math.floor(now / 86400000)
    const held = gatewayQueries(this.db).getExternalUsageDayByCallClientSent({
      call,
      client: p.application,
      deadline: now,
    })
    ensure(held, 409, 'reservation_expired')
    if (held.day !== day) {
      this.release(call)
      this.reserve(call, p)
    }
    ensure(
      gatewayQueries(this.db).updateExternalUsageSentByCallClientDay({
        sent: now,
        call,
        client: p.application,
        day,
      }).changes,
      409,
      'reservation_expired',
    )
  }
  active() {
    const published = this.published()
    ensure(!published.upgradeRequired, 503, 'package_review_required')
    return published
  }
  rule(p: Principal, action: Action) {
    const { version, rules } = this.active()
    const rule = rules.find((x) => x.action === action && x.mode === p.mode)
    ensure(p.actions.includes(action) && rule?.enabled, 403, 'not_authorized')
    return { version, rule }
  }
  block(token: string) {
    this.write(() => {
      gatewayQueries(this.db).addBlockedForBlock({ id: sha(token), at: seconds() })
      if (this.cfg.sharedVault?.rotateReads)
        gatewayQueries(this.db).addBlockedForBlockFromJournal({ at: seconds(), id: 'member:' + sha(token) })
    })
  }
  valid(p: Principal, version: number, token?: string) {
    p.checkRegistration?.()
    if (p.channel === 'external') this.external(p)
    if (token && this.cfg.sharedVault?.rotateReads)
      ensure(!gatewayQueries(this.db).hasBlockedByIdForValid({ id: 'member:' + sha(token) }), 403, 'revoked')
    this.check()
    ensure(!gatewayQueries(this.db).hasGapsBySource({}), 503, 'authority_gap')
    // Account, application and downstream credentials have independent
    // revocation scopes. A global enable cannot undo a client revocation.
    const events = gatewayQueries(this.db).listAuthorityByActorClient({
      actor: p.actor,
      client: p.client,
      id: this.cfg.downstream.id,
    })
    for (const event of events) {
      ensure(Number(event.denied) <= Number(event.granted), 403, 'revoked')
      if (p.issuedAt)
        ensure(
          p.authorityRevision !== undefined
            ? p.authorityRevision >= Number(event.revision)
            : p.issuedAt > Number(event.at),
          403,
          'revoked',
        )
    }
    if (this.active().version !== version)
      ensure(p.boundAction && version >= this.generation(p.mode, p.boundAction, false), 409, 'policy_changed')
    ensure(
      !gatewayQueries(this.db).hasBlockedByIdForValidFromJournal({
        id: token ? sha(token) : null,
        authority: p.authority,
        idAlternative: 'subject:' + p.actor,
        idAlternative4: 'client:' + p.client,
      }),
      403,
      'revoked',
    )
  }
  getOrder(operation: string, principal?: Principal) {
    const row = gatewayQueries(this.db).getOrdersByOperation({ operation }) as unknown as Order | undefined
    ensure(row && (!principal || row.owner === owner(this.cfg, principal)), 404, 'not_found')
    return row
  }
  find(p: Principal, business: string, digest: string) {
    const row = gatewayQueries(this.db).getOrdersByOwnerBusiness({
      owner: owner(this.cfg, p),
      business,
    }) as unknown as Order | undefined
    ensure(!row || row.digest === digest, 409, 'business_conflict')
    return row
  }
  // Only the independently approved lookup field can disclose an enterprise document number.
  receiptId(installation: string, order: Order) {
    if (order.action !== 'stock.submit' || !order.fact || !['done', 'denied'].includes(order.status)) return
    if (
      !this.cfg.installations.some((app) => app.id === installation && app.actions.includes('stock.receipt'))
    )
      return
    const { tools } = this.openings()
    if (
      !tools.some(
        (t) =>
          t.enabled &&
          t.mode === 'user' &&
          t.tool === 'get_outbound' &&
          t.clients.includes(installation) &&
          t.fields.includes('receipt'),
      )
    )
      return
    const approval = this.published()
    if (
      approval.upgradeRequired ||
      !approval.rules.some((r) => r.enabled && r.mode === 'user' && r.action === 'stock.receipt')
    )
      return
    const fact = JSON.parse(order.fact)
    ensure(fact.operationId === order.operation && fact.status === order.status, 409, 'receipt_mismatch')
    return id.parse(fact.receipt)
  }

  // Returning "unsent" is a commitment that a delayed process can no longer
  // spend its old permit. Resolve, fence and close the old round atomically.
  resolveOrder(p: Principal, call: string, business: string, digest: string) {
    return this.write(() => {
      ensure(p.channel === 'internal', 403, 'not_authorized')
      const order = this.find(p, business, digest)
      if (!order || order.status !== 'unsent') return order
      const row = gatewayQueries(this.db).getCallsByIdForResolveOrder({ id: call })
      if (!row) return order
      ensure(
        row.owner === owner(this.cfg, p) &&
          row.operation === order.operation &&
          row.digest === digest &&
          row.origin === 'internal',
        409,
        'business_conflict',
      )
      ensure(
        !gatewayQueries(this.db).hasDispatchesByCallOperation({ call, operation: order.operation }),
        409,
        'dispatch_pending',
      )
      closeWaiting(this.db, 'renewed', call)
      gatewayQueries(this.db).updateCallsStateById({ id: call })
      gatewayQueries(this.db).updateCallToolsGenerationByCall({ generation: secret(), call })
      this.audit('unsent_sealed', call)
      return order
    })
  }
  fail(call: string, generation: string, reason: string) {
    this.write(() => {
      if (!gatewayQueries(this.db).hasCallToolsByCallGeneration({ call, generation })) return
      const retryable = ['resolution_busy', 'resolution_throttled', 'refresh_busy'].includes(reason)
      const changed = gatewayQueries(this.db).updateCallsStateByIdState({
        state: retryable ? 'retryable' : 'failed',
        id: call,
      }).changes
      if (changed) this.release(call)
      this.audit('rejected', call, reason)
    })
  }
  private requireHistory(order: Order) {
    // The latest proof alone cannot establish that every earlier revision
    // remains occupied. UNIQUE(operation, revision) prevents duplicates.
    const span = gatewayQueries(this.db).getIntentsByOperation({ operation: order.operation })
    ensure(
      span?.first === 1 && span.last === order.intent && span.n === order.intent,
      409,
      'intent_history_gap',
    )
  }
  order(
    p: Principal,
    business: string,
    digest: string,
    action: Action,
    proof: string,
    expiry: number,
    expected: number,
    occurrence?: string,
  ) {
    return this.write(() => {
      const previous = this.find(p, business, digest)
      if (previous && previous.status !== 'unsent') return previous
      if (previous) this.requireHistory(previous)
      ensure(expiry > seconds() && expiry <= seconds() + 300, 409, 'intent_expired')
      const operation = previous?.operation ?? secret()
      if (!previous)
        gatewayQueries(this.db).addOrders({
          operation,
          owner: owner(this.cfg, p),
          action,
          business,
          digest,
          origin: p.channel === 'internal' ? p.client : null,
          created: seconds(),
        })
      if (occurrence) {
        const key = sha(JSON.stringify([this.cfg.tenant, this.cfg.resource, p.actor, action, occurrence]))
        if (!previous) gatewayQueries(this.db).addOccurrences({ occurrence: key, operation })
        ensure(
          gatewayQueries(this.db).hasOccurrencesByOccurrenceOperation({ occurrence: key, operation }),
          409,
          'occurrence_conflict',
        )
      }
      const last = gatewayQueries(this.db).getIntentsByOperationForOrder({ operation })
      ensure((last?.revision ?? 0) === (previous?.intent ?? 0), 409, 'intent_history_gap')
      if (last && last.ref === sha(proof)) {
        ensure(Number(last.expires) > seconds(), 409, 'intent_expired')
      } else {
        ensure(expected === (previous?.intent ?? 0), 409, 'intent_changed')
        ensure(
          gatewayQueries(this.db).addIntents({
            ref: sha(proof),
            operation,
            revision: expected + 1,
            expires: expiry,
            created: seconds(),
          }).changes,
          409,
          'intent_replay',
        )
        gatewayQueries(this.db).updateOrdersIntentByOperation({ intent: expected + 1, operation })
        if (last) closeWaiting(this.db, 'reconfirmed', operation)
      }
      return this.getOrder(operation)
    })
  }
  interaction(id: string) {
    const row = gatewayQueries(this.db).getInteractionsById({ id }) as unknown as Interaction | undefined
    ensure(row, 404, 'not_found')
    return row
  }
  wait(
    call: string,
    p: Principal,
    domain: string,
    action: Action,
    digest: string,
    operation?: string,
    generation?: string,
  ) {
    const id = secret(),
      expires = seconds() + 300
    return this.write(() => {
      this.valid(p, this.active().version)
      this.checkBinding(call, generation)
      this.release(call)
      const round = Number(gatewayQueries(this.db).getInteractionsNByCall({ call })?.n)
      if (operation && writes(action))
        ensure(this.getOrder(operation).status === 'unsent', 409, 'already_dispatched')
      gatewayQueries(this.db).addInteractions({
        id,
        call,
        domain,
        owner: owner(this.cfg, p),
        actor: p.actor,
        display: p.display,
        redirect: p.redirect,
        action,
        expires,
        operation: operation ?? null,
        digest,
        kind: gatewayQueries(this.db).getCallToolsToolByCall({ call })!.tool,
        authorization: p.authority,
        round,
      })
      gatewayQueries(this.db).updateCallsStateByIdForWait({ id: call })
      this.audit('waiting', call)
      return this.interaction(id)
    })
  }
  transition(i: Interaction, next: string, command?: string) {
    const updated = gatewayQueries(this.db).updateInteractionsStateRevisionByIdRevisionState({
      state: next,
      command: command ? sha(command) : null,
      id: i.id,
      revision: i.revision,
      previousState: i.state,
      expires: seconds(),
    })
    ensure(updated.changes, 409, 'stale_interaction')
    if (next === 'cancelled' || next === 'denied') queueCleanup(this.db, i.id, i.round, next)
    this.audit(next, i.call)
  }
  claim(
    ref: Reference,
    domain: string,
    digest: string,
    operation?: string,
    confirmation?: string,
    requestId?: string,
    principal?: Principal,
    generation = secret(),
  ) {
    return this.write(() => {
      const i = this.interaction(ref.interactionId)
      ensure(
        i.round === ref.interactionRevision &&
          i.domain === domain &&
          i.digest === digest &&
          i.operation === (operation ?? null) &&
          i.revision === ref.stateRevision &&
          i.state === 'ready',
        409,
        'stale_interaction',
      )
      ensure(!requestId || requestId === i.call, 409, 'stale_interaction')
      if (confirmation) {
        if (operation) this.requireHistory(this.getOrder(operation))
        ensure(
          operation &&
            gatewayQueries(this.db).hasOrdersByOperationStatusRef({
              operation,
              ref: sha(confirmation),
              expires: seconds(),
            }),
          409,
          'intent_changed',
        )
      }
      this.checkBinding(i.call)
      if (principal) this.reserve(i.call, principal)
      this.transition(i, 'consumed', ref.command)
      gatewayQueries(this.db).updateCallToolsGenerationByCall({ generation, call: i.call })
      ensure(
        gatewayQueries(this.db).updateCallsStatePolicyByIdState({ policy: this.active().version, id: i.call })
          .changes,
        409,
        'stale_interaction',
      )
      return i.call
    })
  }
  record(
    p: Principal,
    domain: string,
    digest: string,
    action: Action,
    version: number,
    operation?: string,
    requestId?: string,
    renew = false,
    tool?: string,
    generation = secret(),
  ) {
    const call = requestId ?? secret()
    this.write(() => {
      const binding = this.requireTool(p, action, tool)
      if (requestId && p.channel === 'external' && action === 'stock.read') {
        const prior = gatewayQueries(this.db).getCallsByIdState({ id: call })
        if (prior) {
          ensure(
            prior.origin === 'external' &&
              prior.owner === owner(this.cfg, p) &&
              prior.digest === digest &&
              prior.domain === domain,
            409,
            'business_conflict',
          )
          this.checkBinding(call)
          this.reserve(call, p)
          gatewayQueries(this.db).updateCallsStatePolicyById({ policy: version, id: call })
          gatewayQueries(this.db).updateCallToolsGenerationByCall({ generation, call })
          this.audit('retry', call)
          return
        }
      }
      if (renew && requestId) {
        const previous = gatewayQueries(this.db).getCallsByIdForRecord({ id: call })
        if (previous) {
          ensure(
            previous.origin === 'internal' &&
              previous.owner === owner(this.cfg, p) &&
              previous.digest === digest &&
              previous.action === action &&
              previous.operation === (operation ?? null) &&
              !gatewayQueries(this.db).hasDispatchesByCall({ call }),
            409,
            'renew_denied',
          )
          const latest = gatewayQueries(this.db).getInteractionsByCall({ call })
          ensure(
            !latest ||
              Number(latest.expires) <= seconds() ||
              ['cancelled', 'closed', 'denied', 'consumed'].includes(String(latest.state)),
            409,
            'interaction_open',
          )
          closeWaiting(this.db, 'renewed', call)
          gatewayQueries(this.db).updateCallsStateDomainById({ domain, policy: version, id: call })
          ensure(
            gatewayQueries(this.db).updateCallToolsVersionGenerationByCallModeTool({
              version: binding.toolVersion,
              generation,
              call,
              mode: p.mode,
              tool: binding.name,
              client: p.application,
            }).changes,
            409,
            'tool_changed',
          )
          this.audit('renew', call)
          return
        }
      }
      ensure(
        gatewayQueries(this.db).addCalls({
          id: call,
          origin: p.channel,
          domain,
          owner: owner(this.cfg, p),
          action,
          digest,
          operation: operation ?? null,
          policy: version,
          created: seconds(),
        }).changes,
        409,
        'request_replay',
      )
      gatewayQueries(this.db).addCallTools({
        call,
        mode: p.mode,
        tool: binding.name,
        version: binding.toolVersion,
        generation,
        client: p.application,
      })
      this.reserve(call, p)
    })
    return call
  }
  send(input: {
    call: string
    generation: string
    epoch: string
    proof: string
    order?: Order
    action: Action
    version: number
    p: Principal
    rule: Policy
    token: string
    deadline: number
    source: string
  }) {
    const { call, epoch, proof, order, action, version, p, rule, token, deadline, source } = input
    this.write(() => {
      this.valid(p, version, token)
      ensure(deadline > Date.now(), 409, 'permit_expired')
      this.checkBinding(call, input.generation)
      this.charge(call, p)
      this.audit('measurement', 'decision')
      if (source === 'hit' || source === 'merged') this.audit('measurement', source)
      const writing = writes(action)
      if (writing) {
        if (order) this.requireHistory(order)
        ensure(
          order &&
            order.status === 'unsent' &&
            gatewayQueries(this.db).hasIntentsByOperationRevision({
              operation: order.operation,
              revision: order.intent,
              expires: seconds(),
            }),
          409,
          'intent_expired',
        )
        ensure(
          gatewayQueries(this.db).updateOrdersStatusByOperationIntentStatus({
            operation: order.operation,
            intent: order.intent,
          }).changes,
          409,
          'already_dispatched',
        )
      } else if (order) ensure(!terminal(this.getOrder(order.operation).status), 409, 'already_final')
      const exclusive = Number(writing && !rule.writeReuse)
      if (writing && rule.writeReuse) {
        const partition = gatewayQueries(this.db).getCallsDomainById({ id: call })?.domain
        ensure(partition)
        gatewayQueries(this.db).addWriteWindows({
          credential: sha(token),
          domain: partition,
          deadline: Date.now() + rule.writeReuseSeconds * 1000,
        })
        ensure(
          gatewayQueries(this.db).hasWriteWindowsByCredentialDomain({
            credential: sha(token),
            domain: partition,
            deadline: Date.now(),
          }),
          409,
          'write_window_closed',
        )
      }
      ensure(
        !gatewayQueries(this.db).hasDispatchesByCredentialExclusive({ credential: sha(token), exclusive }),
        409,
        'credential_consumed',
      )
      ensure(
        gatewayQueries(this.db).updateCallsStateSourceByIdStatePolicy({ source, id: call, policy: version })
          .changes,
        409,
        'request_replay',
      )
      ensure(
        gatewayQueries(this.db).addDispatches({
          epoch,
          call,
          operation: writing ? order!.operation : null,
          proof: sha(proof),
          credential: sha(token),
          exclusive,
          at: Date.now(),
        }).changes,
        409,
        'already_dispatched',
      )
      this.audit('dispatch', call, source)
    })
  }
  fact(operation: string, data: Record<string, unknown>, source: string, notify = true) {
    const order = this.getOrder(operation)
    const status = String(data.status)
    ensure(
      data.operationId === operation &&
        ['pending', 'approved', 'rejected', 'done', 'denied', 'cancelled'].includes(status),
      409,
      'invalid_receipt',
    )
    if (order.fact)
      ensure(JSON.parse(order.fact).application === data.application, 409, 'application_mismatch')
    if (terminal(order.status))
      ensure(status === order.status || ['pending', 'approved'].includes(status), 409, 'conflicting_outcome')
    if (
      terminal(order.status) ||
      order.status === status ||
      (order.status === 'approved' && status === 'pending')
    )
      return
    const revision = order.revision + 1,
      fact = JSON.stringify(data)
    gatewayQueries(this.db).addReceipts({ id: secret(), operation, revision, source, fact, at: seconds() })
    gatewayQueries(this.db).updateOrdersStatusRevisionByOperation({ status, revision, fact, operation })
    if (terminal(status)) closeWaiting(this.db, 'terminal', operation)
    const app = this.cfg.installations.find((c) => c.id === order.origin && c.notify)
    if (notify && app) {
      const event = secret()
      gatewayQueries(this.db).addOutbox({
        id: event,
        installation: app.id,
        operation,
        revision,
        kind: status,
        at: seconds(),
      })
      // Freeze the transport payload alongside the original event. User disclosure
      // is checked separately at each read, even after a lost acknowledgement.
      if (app.receiptIds) {
        const receipt = this.receiptId(app.id, this.getOrder(operation))
        if (receipt) gatewayQueries(this.db).addOutboxTicket({ event, receipt })
      }
    }
  }
}
export function initializeGateway(raw: unknown) {
  const cfg = config(raw)
  mkdirSync(cfg.folder, { recursive: true, mode: 0o700 })
  new Journal(cfg, true).db.close()
}
