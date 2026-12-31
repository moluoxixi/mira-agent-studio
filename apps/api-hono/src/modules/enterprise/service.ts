import { builtin, isToolSet, type ToolBinding } from '@mira/contracts/tool-binding'
import type { Access } from '../access/public.ts'
import type { Budget } from '../budget/public.ts'
import {
  Failure,
  changed,
  conflict,
  digest,
  hash,
  id,
  list,
  shape,
  space,
  type Actor,
  type Database,
  type Json,
  type Routes,
} from '../core/public.ts'
import { callback } from './callbacks.ts'
import { readEvidence } from './evidence.ts'
import { Gateway } from './gateway.ts'
import { Ledger, READ, type EnterpriseJobs, type InventoryValidator } from './ledger.ts'
import { Orders } from './orders.ts'
import { siteInventory } from './site.ts'
import { type OrderSources } from './sources.ts'
import { EnterpriseStore } from './store.generated.ts'

function rightFor(operation: string) {
  switch (operation) {
    case 'status':
      return ''
    case 'approve':
    case 'reject':
      return 'policy.review'
    case 'approveTools':
    case 'rejectTools':
      return 'tools.review'
    case 'probe':
    case 'propose':
    case 'withdraw':
      return 'policy.manage'
    case 'proposeTools':
    case 'withdrawTools':
      return 'tools.manage'
    default:
      throw Failure.invalid()
  }
}

// Explicit grants supersede the legacy permission for the same duty only.
export function management(permissions: ReadonlySet<string>) {
  const grants = new Map<string, string>()
  for (const duty of ['manage', 'review']) {
    const scoped = ['policy.' + duty, 'tools.' + duty]
    const fallback = duty === 'manage' ? 'enterprise.admin' : 'enterprise.review'
    const legacy = permissions.has(fallback) && !scoped.some((r) => permissions.has('enterprise.' + r))
    for (const right of scoped) {
      if (legacy) grants.set(right, fallback)
      else if (permissions.has('enterprise.' + right)) grants.set(right, 'enterprise.' + right)
    }
  }
  return grants
}

function project(answer: Json, current: Map<string, string>, requested: string) {
  const remote = answer.management
  if ('management' in answer && !Array.isArray(remote)) throw Failure.unavailable()
  const rights = [...current.keys()]
    .filter((right) => !Array.isArray(remote) || remote.includes(right))
    .sort()
  if (!rights.length || (requested && !rights.includes(requested))) throw Failure.forbidden()
  const result: Json = { management: rights }
  if (rights.some((r) => r.startsWith('tools.')))
    for (const key of ['toolVersion', 'tools', 'eligible', 'pendingTools'])
      if (key in answer) result[key] = answer[key]
  if (rights.some((r) => r.startsWith('policy.')))
    for (const key of [
      'version',
      'rules',
      'upgradeRequired',
      'checks',
      'allowWriteReuse',
      'remoteStock',
      'holderBound',
      'rotateReads',
      'pending',
      'packages',
      'resource',
      'issuer',
      'client',
      'usage',
      'measurements',
      'counts',
    ])
      if (key in answer) result[key] = answer[key]
  return result
}

function checkPolicy(op: string, input: Json) {
  switch (op) {
    case 'probe':
      return shape(input, 'requestId', 'op')
    case 'propose':
      return shape(input, 'requestId', 'op', 'version', 'rules')
    case 'proposeTools':
      return shape(input, 'requestId', 'op', 'version', 'tools')
    default:
      return shape(input, 'requestId', 'op', 'version', 'digest')
  }
}

export class Enterprise {
  private readonly sources: OrderSources
  readonly #enterpriseStore: EnterpriseStore
  static readonly ROUTES: Routes = {
    enterprise: [
      'status',
      'catalog',
      'policy',
      'prepare',
      'confirm',
      'dispatch',
      'continue',
      'receipt',
      'todo',
    ],
  }
  private readonly db: Database
  private readonly access: Access
  private readonly orders = new Map<string, Orders>()
  private readonly publication = new Map<string, { until: number; status: Json }>()

  constructor(db: Database, access: Access, budget: Budget, sources: OrderSources) {
    this.sources = sources
    this.#enterpriseStore = new EnterpriseStore(db)
    this.db = db
    this.access = access
    for (const [tenant, gateway] of Gateway.load(access.config)) {
      this.orders.set(tenant, new Orders(new Ledger(db, access, budget, gateway, sources)))
    }
  }

  attach(jobs: EnterpriseJobs) {
    for (const order of this.orders.values()) order.ledger.attach(jobs)
  }
  inventory(validator: InventoryValidator) {
    for (const order of this.orders.values()) order.ledger.inventory(validator)
  }
  endpoint(a: Actor) {
    return this.domain(a).ledger.endpoint
  }

  private domain(a: Actor) {
    if (a.node || a.space == null) throw Failure.forbidden()
    const domain = this.orders.get(a.tenant)
    if (!domain) throw Failure.unavailable()
    return domain
  }
  assigned(a: Actor, job: string) {
    return this.domain(a).assigned(a, job)
  }
  purchaseExecute(a: Actor, job: string, attempt: string) {
    return this.domain(a).shipment.execute(a, job, attempt)
  }
  // Read and cancel use the same predicate. While the job still says ready the call may already be sending.
  cancellableReads(a: Actor, jobs: string[]) {
    const endpoint = this.orders.get(a.tenant)?.ledger.endpoint
    if (!jobs.length || !endpoint || !a.space || a.node || !this.access.permissions(a).has('jobs.cancel'))
      return new Map<string, string>()
    const steps = this.sources.work.readyCalls({
      tenantId: a.tenant,
      spaceId: a.space,
      actor: a.actor,
      jobIds: JSON.stringify(jobs),
    })
    const pending = new Map(steps.map((step) => [step.call_id, step]))
    const rows = this.#enterpriseStore.enterpriseCancellableReads({
      tenantId: a.tenant,
      installationRef: endpoint.client,
      spaceId: a.space,
      memberId: a.actor,
      identityEpoch: a.identityEpoch,
      membershipEpoch: this.access.member(a, a.space),
      callIds: JSON.stringify([...pending.keys()]),
    })
    const calls = new Map<string, string>()
    for (const row of rows) {
      const step = pending.get(row.call_id)
      if (step && step.job_id === row.job_id && step.tool === row.tool) calls.set(step.job_id, row.call_id)
    }
    return calls
  }
  cancelRead(a: Actor, job: string) {
    const call = this.cancellableReads(a, [job]).get(job)
    if (!call) throw conflict()
    const ledger = this.domain(a).ledger
    const item = ledger.owned(a, call)
    ledger.outcome(item, { state: 'cancelled', operation: null, revision: 0, business: null })
    ledger.notify(a, call)
  }
  purchaseRetry(a: Actor, job: string, call: string) {
    this.domain(a).purchase.retry(a, job, call)
  }
  receiptText(a: Actor, call: string) {
    return this.domain(a).receiptText(a, call)
  }
  siteInventory(a: Actor, origin: string, sku: string, lookupOnly: boolean, recheck: () => void) {
    return siteInventory(this.domain(a).ledger, a, origin, sku, lookupOnly, recheck)
  }

  // Bind each answer to its complete local definition, not its name or the current default.
  async checkOffers(a: Actor, offers: Json[]) {
    const tools = (offer: Json) => {
      if (offer.tools === undefined) return []
      if (!isToolSet(offer.tools)) throw Failure.invisible()
      return offer.tools.filter((binding) => !builtin(binding))
    }
    const pending = new Map<string, ToolBinding>()
    for (const offer of offers) for (const item of tools(offer)) pending.set(digest(item), item)
    const entries = [...pending]
    const allowed = new Set<string>()
    for (let i = 0; i < entries.length; i += 32) {
      const batch = entries.slice(i, i + 32)
      const endpoint = this.domain(a).ledger.endpoint
      const request = this.db.transaction(() => ({
        ...endpoint.context(a),
        identityEpoch: a.identityEpoch,
        membershipEpoch: this.access.member(a, space(a)),
        op: 'checkUses',
        input: { bindings: batch.map(([, item]) => item) },
      }))
      const status = await endpoint.post('onboarding', request)
      const decisions = status.decisions
      if (status.state !== 'verified' || !Array.isArray(decisions) || decisions.length !== batch.length)
        throw Failure.unavailable()
      batch.forEach(([key, item], index) => {
        if (decisions[index] === null) return
        if (decisions[index] !== item.definitionDigest) throw Failure.unavailable()
        allowed.add(key)
      })
    }
    return (offer: Json) => tools(offer).every((binding) => allowed.has(digest(binding)))
  }

  async checkUse(a: Actor, binding: ToolBinding) {
    const endpoint = this.domain(a).ledger.endpoint
    const request = this.db.transaction(() => ({
      ...endpoint.context(a),
      identityEpoch: a.identityEpoch,
      membershipEpoch: this.access.member(a, a.space!),
      op: 'checkUse',
      input: binding,
    }))
    const status = await endpoint.post('onboarding', request)
    if (status.state !== 'verified' || status.definitionDigest !== binding.definitionDigest)
      throw Failure.unavailable()
  }

  async refreshTools(a: Actor, author: string, bindings: unknown[]) {
    const key = digest(a)
    this.publication.delete(key)
    const endpoint = this.orders.get(a.tenant)?.ledger.endpoint
    if (!endpoint) return
    this.db.transaction(() => this.access.require(a, READ))
    const until = performance.now() + 3000
    const request = this.db.transaction(() => ({
      ...endpoint.context(a),
      identityEpoch: a.identityEpoch,
      membershipEpoch: this.access.member(a, a.space!),
      op: 'checkBindings',
      input: { author, bindings },
    }))
    const status = await endpoint.post('onboarding', request)
    if (status.state !== 'verified' || typeof status.digest !== 'string') throw Failure.unavailable()
    if (!isToolSet(bindings)) throw Failure.invalid()
    const proofs = list(status, 'proofs', 32)
    if (proofs.length !== bindings.length) throw Failure.mismatch()
    this.db.transaction(() => {
      this.access.require(a, READ)
      const tenantId = a.tenant,
        spaceId = space(a)
      if (this.access.member(a, spaceId) !== request.membershipEpoch) throw Failure.forbidden()
      for (const [pos, binding] of bindings.entries()) {
        const key = { tenantId, spaceId, bindingDigest: digest(binding) }
        const prior = this.#enterpriseStore.enterpriseSupply(key)
        const business = proofs[pos]
        if (!business) {
          if (prior) throw Failure.mismatch()
          continue
        }
        const tool = {
          installation: binding.installation,
          action: binding.policy.action,
          effect: binding.policy.effect,
          fields: binding.fields.map((name) => ({ name })),
          parameters: binding.parameters,
          business,
        }
        const proof = readEvidence(spaceId, endpoint.client, binding.serviceId, tool)
        if (!proof) continue
        const proofDigest = digest(tool)
        if (prior) {
          if (prior.proof_digest !== proofDigest) throw Failure.mismatch()
        } else {
          const contentId = this.access.putContent(a, 'tool.business', tool)
          changed(this.#enterpriseStore.enterpriseProve({ ...key, proofDigest, contentId }))
        }
      }
    })
    status.bound = digest(bindings)
    delete status.proofs
    for (const [actor, value] of this.publication)
      if (value.until <= performance.now()) this.publication.delete(actor)
    if (this.publication.size >= 1024 || until <= performance.now()) throw Failure.unavailable()
    this.publication.set(key, { until, status })
  }

  // A pinned definition describes fields. Actual use still requires the live gateway check.
  supplies(a: Actor, source: string, tools: unknown) {
    if (!isToolSet(tools)) throw Failure.invalid()
    return tools.flatMap((binding) => {
      const row = this.#enterpriseStore.enterpriseSupply({
        tenantId: a.tenant,
        spaceId: source,
        bindingDigest: digest(binding),
      })
      if (!row) return []
      const value = this.access.content(a, 'tool.business', row.content_id)
      if (row.proof_digest !== digest(value)) throw Failure.mismatch()
      const proof = readEvidence(source, binding.installation, binding.serviceId, value)
      return proof ? [proof] : []
    })
  }

  requireTools(a: Actor, tools: unknown): string {
    if (!Array.isArray(tools)) throw Failure.invalid()
    if (!tools.length) return digest(tools)
    this.access.require(a, READ)
    const endpoint = this.domain(a).ledger.endpoint
    const snapshot = this.publication.get(digest(a))
    if (!snapshot || snapshot.until <= performance.now()) throw Failure.unavailable()
    const { status } = snapshot
    if (status.bound !== digest(tools)) throw Failure.forbidden()
    return hash(endpoint.tenant, endpoint.client, id(status, 'digest'))
  }

  async handle(a: Actor, operation: string, input: Json): Promise<object> {
    if (a.node) throw Failure.forbidden()
    if (operation === 'enterprise.todo')
      return this.db.transaction(() => {
        shape(input)
        this.access.require(a, 'enterprise.receipt')
        this.access.require(a, 'jobs.read')
        if (!a.space || a.sessionId.startsWith('staff:')) throw Failure.forbidden()
        return {
          items: this.db.config.capabilities.has('jobs') ? (this.orders.get(a.tenant)?.todo(a) ?? []) : [],
        }
      })
    if (!['enterprise.status', 'enterprise.catalog', 'enterprise.policy'].includes(operation))
      return this.domain(a).handle(a, operation, input)
    const catalog = operation === 'enterprise.catalog',
      status = catalog || operation === 'enterprise.status'
    const op = status ? 'status' : id(input, 'op')
    const right = rightFor(op)
    if (status) shape(input)
    else if (op === 'status') throw Failure.invalid()
    const { permission, manager, grants } = this.db.transaction(() => {
      const grants = management(this.access.permissions(a))
      const manager = !catalog && grants.size > 0
      const permission = status ? (manager ? grants.values().next().value : READ) : grants.get(right)
      if (!permission) throw Failure.forbidden()
      this.access.require(a, permission)
      return { manager, grants, permission }
    })
    if (status && !this.orders.has(a.tenant)) return { state: 'unconfigured' }
    const endpoint = this.domain(a).ledger.endpoint
    const request = endpoint.context(a)
    if (manager) {
      request.op = op
      if (!status) {
        checkPolicy(op, input)
        this.access.command(a, operation, input, () => ({ requested: true }), permission)
        for (const key of ['requestId', 'version', 'rules', 'tools', 'digest'])
          if (key in input) request[key] = input[key]
      }
    }
    const answer = await endpoint.post(manager ? 'admin/policies' : 'availability', request)
    return this.db.transaction(() => {
      this.access.require(a, permission)
      if (!manager) return answer
      const current = management(this.access.permissions(a))
      for (const name of current.keys()) if (!grants.has(name)) current.delete(name)
      return project(answer, current, right)
    })
  }

  async gateway(path: string, headers: Headers, input: Json): Promise<object> {
    const tenant = input[path === '/api/gateway/events' ? 'tenantRef' : 'tenant']
    const orders = typeof tenant === 'string' ? this.orders.get(tenant) : undefined
    if (!orders?.ledger.endpoint.accepts(headers)) throw Failure.unauthorized()
    if (typeof input.action === 'string' && input.action.startsWith('procurement.'))
      return orders.shipment.verify(path, input)
    return callback(orders.ledger, path, input)
  }

  callForReview(q: Readonly<{ tenantId: string; callId: string }>) {
    return this.#enterpriseStore.enterpriseCall(q)
  }
}
