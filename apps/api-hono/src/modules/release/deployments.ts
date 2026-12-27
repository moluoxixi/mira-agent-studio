import { requireSponsor } from '../budget/public.ts'
import type { Db03Access } from '../access/public.ts'
import {
  Failure,
  type Db03Actor,
  type Row,
  type Json,
  type Routes,
  type Database,
  asObject,
  bool,
  changed,
  conflict,
  found,
  id,
  ids,
  only,
  positive,
  revision,
  shape,
  space,
  write,
} from '../core/public.ts'
import type { Db03Runtime } from '../runtime/public.ts'
import type { Db03Model, ModelBinding } from '../model/public.ts'
import { type Db03Agents, binding } from './agents.ts'
import { type Db03Bindings, direct, fields, view } from './bindings.ts'

export type Selection = {
  basis: Row
  release: Row
  config: Json
  executor: Db03Actor
  id: string
  agent: string
  version: number
  model: ModelBinding
  deliverable: boolean
  choice?: { kind: 'default' | 'pilot' | 'only'; revision: number; expiresMs?: number }
  summary: () => Json
}

function routed(item: Selection, choice: NonNullable<Selection['choice']>): Selection {
  return { ...item, choice, summary: () => ({ ...item.summary(), choice }) }
}
function equivalent(a: Selection, b: Selection) {
  return [
    'agent_id',
    'target_kind',
    'target_id',
    'purpose',
    'payer',
    'sponsor_space',
    'accepted_fields',
  ].every((key) => a.basis.fields[key] === b.basis.fields[key])
}
export class Db03Deployments {
  static readonly ROUTES: Routes = {
    deployments: ['activate', 'setDefault', 'pilot', 'stop', 'list'],
    agents: ['available', 'resolveRoute'],
  }
  private readonly db: Database
  private readonly access: Db03Access
  private readonly agents: Db03Agents
  private readonly bindings: Db03Bindings
  private readonly models: Db03Model
  private readonly runtime: Db03Runtime
  constructor(
    db: Database,
    access: Db03Access,
    agents: Db03Agents,
    bindings: Db03Bindings,
    models: Db03Model,
    runtime: Db03Runtime,
  ) {
    this.db = db
    this.access = access
    this.agents = agents
    this.bindings = bindings
    this.models = models
    this.runtime = runtime
  }

  handle(a: Db03Actor, op: string, input: Json): object {
    if (op === 'deployments.list' || op.startsWith('agents.'))
      return this.db.transaction(() => {
        this.access.require(a, op)
        if (op === 'agents.resolveRoute') {
          only(input, 'agentId', 'version', 'basisId')
          return this.resolve(a, input, 'chat').summary()
        }
        shape(input)
        if (op === 'agents.available')
          return { items: this.visible(a, null, 'chat').map((item) => item.summary()) }
        return {
          items: this.bindings
            .list(a)
            .filter((row) => this.bindings.audience(a, row) && row.text('state') !== 'pending')
            .map((row) => {
              const item = view(row)
              if (row.fields.automatic != null) item.automatic = row.number('automatic') === 1
              if (row.fields.activated_ms != null) item.activatedMs = row.number('activated_ms')
              if (row.fields.stopped_ms != null) item.stoppedMs = row.number('stopped_ms')
              if (row.fields.finish_until != null) item.finishUntil = row.number('finish_until')
              for (const type of ['default', 'pilot']) {
                const route = this.selected(a, row.text('agent_id'), type)
                item[type + 'Revision'] = route?.number('revision') ?? 0
                if (route?.text('basis_id') !== row.text('basis_id')) continue
                if (type === 'pilot') {
                  if (route.fields.baseline == null || route.number('expires_ms') <= Date.now()) continue
                  item.pilotExpiresMs = route.number('expires_ms')
                  if (!this.live(a, route)) {
                    item.pilotPaused = true
                    continue
                  }
                } else if (!this.live(a, route)) continue
                item[type] = true
              }
              return item
            }),
        }
      })
    return this.access.command(a, op, input, () => this.deploy(a, op, input))
  }
  private selected(a: Db03Actor, agent: string, type: string) {
    return this.db.one('grant.selection', a.tenant, agent, a.space, type)
  }

  // A selection created before revision tracking has to be confirmed again.
  private live(a: Db03Actor, route: Row) {
    try {
      const target = this.bindings.get(a.tenant, route.text('basis_id'))
      this.bindings.current(a, target, false)
      if (route.fields.basis_rev !== target.number('revision')) return false
      if (route.text('kind') === 'default') return true
      if (!route.fields.baseline || route.number('expires_ms') <= Date.now()) return false
      const baseline = this.bindings.get(a.tenant, route.text('baseline'))
      this.bindings.current(a, baseline, false)
      return route.fields.baseline_rev === baseline.number('revision')
    } catch (error) {
      if (!(error instanceof Failure) || error.status >= 500) throw error
      return false
    }
  }

  private named(a: Db03Actor, pilot: Row) {
    return this.db.one(
      'grant.isPilot',
      a.tenant,
      pilot.text('basis_id'),
      pilot.number('revision'),
      a.actor,
      this.access.member(a, space(a)),
      this.access.person(a.tenant, a.actor),
    )
  }

  checkFollowUp(a: Db03Actor, session: Row) {
    requireSponsor(this.db, this.access, this.bindings.get(a.tenant, session.text('basis_id')))
    if (session.fields.choice_kind !== 'pilot') return
    const pilot = this.selected(a, session.text('agent_id'), 'pilot')
    if (
      !pilot ||
      pilot.number('revision') !== session.number('choice_revision') ||
      pilot.text('basis_id') !== session.text('basis_id') ||
      session.number('pilot_expires_ms') <= Date.now() ||
      !this.live(a, pilot) ||
      !this.named(a, pilot)
    )
      throw new Failure(409, 'ROUTE_CHANGED')
  }

  private deploy(a: Db03Actor, op: string, input: Json) {
    const { db, access, bindings } = this,
      t = a.tenant,
      key = id(input, 'basisId')
    const row = bindings.get(t, key)
    bindings.receiver(a, row)
    const now = Date.now()
    if (op === 'deployments.activate') {
      write(input, 'basisId', 'automatic')
      const next = revision(input, row.number('revision'))
      changed(db.update('grant.change', 'active', t, key, next - 1, 'accepted'))
      changed(db.update('grant.scope', t, key, bool(input, 'automatic') ? 1 : 0, now))
      return this.current(a, key, row.text('purpose'), false).summary()
    }
    if (op === 'deployments.stop') {
      write(input, 'basisId', 'finishUntil')
      const next = revision(input, row.number('revision')),
        until = 'finishUntil' in input ? positive(input, 'finishUntil') : now
      if (until > row.number('expires_ms') || until < now) throw Failure.invalid()
      changed(db.update('grant.stop', now, until, t, key))
      changed(db.update('grant.change', 'stopped', t, key, next - 1, 'active'))
      return { basisId: key, revision: next, state: 'stopped' }
    }
    const pilot = op === 'deployments.pilot'
    if (pilot) write(input, 'basisId', 'members', 'expiresMs')
    else if (op === 'deployments.setDefault') write(input, 'basisId')
    else throw Failure.invisible()
    if (direct(row) || row.text('purpose') !== 'chat') throw Failure.forbidden()
    const target = this.current(a, key, 'chat', false)
    if (row.number('automatic') !== 1) throw conflict()
    const type = pilot ? 'pilot' : 'default',
      agent = target.agent
    if (pilot) {
      const prior = db.one('grant.currentPilot', t, agent)
      if (prior && prior.number('expires_ms') > now) throw new Failure(409, 'PILOT_EXISTS')
      db.update('grant.clearPilot', t, agent, now)
    }
    const next = revision(input, this.selected(a, agent, type)?.number('revision') ?? 0)
    let baseline = null,
      baselineRevision = null,
      expires = null
    if (pilot) {
      const main = found(this.selected(a, agent, 'default'))
      baseline = main.text('basis_id')
      const base = this.current(a, baseline, 'chat', false)
      baselineRevision = base.basis.number('revision')
      if (
        main.fields.basis_rev !== baselineRevision ||
        !equivalent(base, target) ||
        base.version === target.version
      )
        throw conflict()
      expires = positive(input, 'expiresMs')
      if (expires <= now || expires > Math.min(row.number('expires_ms'), base.basis.number('expires_ms')))
        throw Failure.invalid()
      const members = ids(input, 'members', 100),
        people = new Set<string>()
      if (!members.length) throw Failure.invalid()
      for (const member of members) {
        const relation = db.one('grant.member', t, space(a), member)
        if (
          !relation ||
          !access.eligible(t, member, 'jobs.submit') ||
          !access.eligible(t, member, 'models.use')
        )
          throw Failure.forbidden()
        const person = access.person(t, member)
        if (people.has(person)) throw Failure.invalid()
        people.add(person)
        changed(db.update('grant.pilot', t, key, next, member, relation.number('membership_epoch'), person))
      }
    }
    changed(
      db.update(
        'grant.select',
        t,
        agent,
        space(a),
        type,
        next,
        key,
        baseline,
        expires,
        now,
        row.number('revision'),
        baselineRevision,
      ),
    )
    return { basisId: key, kind: type, revision: next }
  }

  current(a: Db03Actor, key: string, purpose: string, continuing: boolean) {
    return this.checked(a, this.bindings.get(a.tenant, key), purpose, continuing)
  }
  private checked(a: Db03Actor, row: Row, purpose: string, continuing: boolean): Selection {
    this.bindings.current(a, row, continuing)
    const selected = this.inspect(a, row, purpose)
    const { executor, release } = selected
    if (
      this.runtime.requireEnvironment(executor, release.text('environment_id')) !==
      release.number('environment_rev')
    )
      throw Failure.forbidden()
    this.models.authorize(a, selected.model, 'chat')
    return selected
  }
  receipt(a: Db03Actor, key: string, purpose: string) {
    const row = this.bindings.get(a.tenant, key)
    this.bindings.receipt(a, row)
    const selected = this.inspect(a, row, purpose)
    this.models.checkReceiptGrant(a, selected.model)
    return selected
  }
  private inspect(a: Db03Actor, row: Row, purpose: string): Selection {
    const { db, access, agents } = this,
      t = a.tenant
    if (row.text('purpose') !== purpose) throw Failure.forbidden()
    const agent = row.text('agent_id'),
      version = row.number('version')
    const release = found(db.one('agent.release', t, agent, version))
    const source = release.text('space_id'),
      publisher = release.text('publisher')
    const author = db.one('grant.member', t, source, publisher)
    if (
      !author ||
      author.number('membership_epoch') !== release.number('member_epoch') ||
      author.number('identity_epoch') !== release.number('identity_epoch') ||
      !access.eligible(t, publisher, 'agents.publish')
    )
      throw Failure.forbidden()
    const config = agents.config(a, release)
    const executor: Db03Actor = {
      tenant: t,
      actor: publisher,
      space: source,
      sessionId: '',
      identityEpoch: author.number('identity_epoch'),
      node: false,
    }
    agents.instructions(a, source, config)
    const model = { ...binding(source, agent, config), basisId: row.text('basis_id') }
    const empty = (value: unknown) => value === undefined || (Array.isArray(value) && value.length === 0)
    const deliverable =
      row.text('target_kind') === 'space' &&
      purpose === 'chat' &&
      fields(row).has('deliver') &&
      config.execution === 'answer' &&
      config.delivery === 'whole' &&
      !('soul' in config) &&
      !('knowledgeRevision' in config) &&
      empty(config.skills) &&
      empty(config.tools) &&
      empty(config.collaborators)
    return {
      basis: row,
      deliverable,
      release,
      config,
      executor,
      id: row.text('basis_id'),
      agent,
      version,
      model,
      summary: () => {
        const item = view(row)
        if (Array.isArray(item.fields))
          item.fields = item.fields.filter(
            (field) =>
              (field !== 'knowledge' || 'knowledgeRevision' in config) &&
              (field !== 'deliver' || deliverable),
          )
        if (fields(row).has('tools')) item.tools = config.tools ?? []
        return item
      },
    }
  }
  visible(a: Db03Actor, agent: string | null, purpose: string) {
    const items: Selection[] = []
    for (const row of this.db.all('grant.visible', a.tenant, purpose, a.space, a.actor)) {
      if (agent !== null && agent !== row.text('agent_id')) continue
      try {
        items.push(this.checked(a, row, purpose, false))
      } catch (error) {
        if (!(error instanceof Failure) || error.status >= 500) throw error
      }
    }
    return items
  }
  resolve(a: Db03Actor, input: Json, purpose: string) {
    const automatic = 'selection' in input && 'choice' in asObject(input.selection)
    if (automatic && 'version' in input) throw Failure.invalid()
    const agent = id(input, 'agentId'),
      basis = !automatic && 'basisId' in input ? id(input, 'basisId') : null
    const version = 'version' in input ? positive(input, 'version') : 0
    const options = this.visible(a, agent, purpose).filter(
      (item) => (!basis || item.id === basis) && (!version || item.version === version),
    )
    if (!options.length) throw new Failure(409, 'NO_ROUTE')
    const first = options[0]
    if (options.length === 1 && (basis || version)) return first
    if (
      purpose !== 'chat' ||
      version ||
      options.some((item) => !equivalent(first, item) || item.basis.number('automatic') !== 1)
    )
      throw new Failure(409, 'ROUTE_REQUIRED')
    const pilot = this.selected(a, agent, 'pilot')
    if (pilot?.fields.baseline && pilot.number('expires_ms') > Date.now() && this.named(a, pilot)) {
      const baseline = options.find((item) => item.id === pilot.fields.baseline)
      const target = options.find((item) => item.id === pilot.text('basis_id'))
      if (
        !baseline ||
        !target ||
        pilot.fields.basis_rev !== target.basis.number('revision') ||
        pilot.fields.baseline_rev !== baseline.basis.number('revision')
      )
        throw new Failure(409, 'NO_ROUTE')
      return routed(target, {
        kind: 'pilot',
        revision: pilot.number('revision'),
        expiresMs: pilot.number('expires_ms'),
      })
    }
    const selected = this.selected(a, agent, 'default')
    if (selected) {
      const base = options.find((item) => item.id === selected.text('basis_id'))
      if (!base || selected.fields.basis_rev !== base.basis.number('revision'))
        throw new Failure(409, 'NO_ROUTE')
      return routed(base, { kind: 'default', revision: selected.number('revision') })
    }
    if (options.length === 1) return routed(first, { kind: 'only', revision: 0 })
    throw new Failure(409, 'ROUTE_REQUIRED')
  }
}
