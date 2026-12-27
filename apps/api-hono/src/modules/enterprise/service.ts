import type { Db03Access } from '../access/public.ts'
import type { Db03Budget } from '../budget/public.ts'
import {
  Failure,
  asObject,
  bool,
  digest,
  hash,
  id,
  list,
  positive,
  sha256,
  shape,
  type Database,
  type Db03Actor,
  type Json,
  type Routes,
} from '../core/public.ts'
import { callback } from './callbacks.ts'
import { Gateway } from './gateway.ts'
import { Ledger, READ, type EnterpriseJobs, type InventoryValidator } from './ledger.ts'
import { Purchase } from './purchase.ts'
import { Orders } from './orders.ts'
import { siteInventory } from './site.ts'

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
function management(permissions: ReadonlySet<string>) {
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

export class Db03Enterprise {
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
  private readonly access: Db03Access
  private readonly orders = new Map<string, Orders>()
  private readonly publication = new Map<string, { until: number; status: Json }>()

  constructor(db: Database, access: Db03Access, budget: Db03Budget) {
    this.db = db
    this.access = access
    for (const [tenant, gateway] of Gateway.load(access.config)) {
      this.orders.set(tenant, new Orders(new Ledger(db, access, budget, gateway)))
    }
  }

  attach(jobs: EnterpriseJobs) {
    for (const order of this.orders.values()) order.ledger.attach(jobs)
  }
  inventory(validator: InventoryValidator) {
    for (const order of this.orders.values()) order.ledger.inventory(validator)
  }
  private domain(a: Db03Actor) {
    if (a.node || a.space == null) throw Failure.forbidden()
    const domain = this.orders.get(a.tenant)
    if (!domain) throw Failure.unavailable()
    return domain
  }
  assigned(a: Db03Actor, job: string) {
    return this.domain(a).assigned(a, job)
  }
  purchaseExecute(a: Db03Actor, job: string, attempt: string) {
    return new Purchase(this.domain(a).ledger).execute(a, job, attempt)
  }
  purchaseRetry(a: Db03Actor, job: string, call: string) {
    new Purchase(this.domain(a).ledger).retry(a, job, call)
  }
  receiptText(a: Db03Actor, call: string) {
    return this.domain(a).receiptText(a, call)
  }
  siteInventory(a: Db03Actor, origin: string, sku: string, recheck: () => void) {
    return siteInventory(this.domain(a).ledger, a, origin, sku, recheck)
  }

  async refreshTools(a: Db03Actor) {
    const key = digest(a)
    this.publication.delete(key)
    const endpoint = this.orders.get(a.tenant)?.ledger.endpoint
    if (!endpoint) return
    this.db.transaction(() => this.access.require(a, READ))
    const until = performance.now() + 3000
    const status = await endpoint.post('availability', endpoint.context(a))
    if (status.state !== 'ready') throw Failure.unavailable()
    for (const [actor, value] of this.publication)
      if (value.until <= performance.now()) this.publication.delete(actor)
    if (this.publication.size >= 1024 || until <= performance.now()) throw Failure.unavailable()
    this.publication.set(key, { until, status })
  }

  requireTools(a: Db03Actor, tools: unknown): string {
    if (!Array.isArray(tools)) throw Failure.invalid()
    if (!tools.length) return digest(tools)
    this.access.require(a, READ)
    const endpoint = this.domain(a).ledger.endpoint
    const snapshot = this.publication.get(digest(a))
    if (!snapshot || snapshot.until <= performance.now()) throw Failure.unavailable()
    const { status } = snapshot,
      selected = new Map<string, Json>()
    const available = list(status, 'tools', 4096).map(asObject)
    for (const value of tools) {
      const name = id({ tool: value }, 'tool')
      if (selected.has(name)) throw Failure.invalid()
      const tool = available.find(
        (tool) =>
          tool.tool === name &&
          tool.mode === 'user' &&
          bool(tool, 'enabled') &&
          positive(tool, 'version') === 1 &&
          Array.isArray(tool.fields) &&
          tool.fields.length > 0,
      )
      if (!tool) throw Failure.forbidden()
      selected.set(name, tool)
    }
    const sorted = Object.fromEntries([...selected].sort(([a], [b]) => (a < b ? -1 : a > b ? 1 : 0)))
    return hash(
      endpoint.tenant,
      endpoint.client,
      String(positive(status, 'policyVersion')),
      String(positive(status, 'toolVersion')),
      sha256(JSON.stringify(sorted)),
    )
  }

  async handle(a: Db03Actor, operation: string, input: Json): Promise<object> {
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
    const ledger = typeof tenant === 'string' ? this.orders.get(tenant)?.ledger : undefined
    if (!ledger?.endpoint.accepts(headers)) throw Failure.unauthorized()
    if (typeof input.action === 'string' && input.action.startsWith('procurement.'))
      return new Purchase(ledger).dispatch.verify(path, input)
    return callback(ledger, path, input)
  }
}
