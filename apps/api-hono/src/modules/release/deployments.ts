import type { Access } from '../access/public.ts'
import type { Views } from '../core/public.ts'
import {
  type Actor,
  type Database,
  Failure,
  type Json,
  type Routes,
  asObject,
  bool,
  changed,
  conflict,
  found,
  id,
  ids,
  only,
  positive,
  requiredColumn,
  revision,
  shape,
  space,
  write,
} from '../core/public.ts'
import type { Enterprise } from '../enterprise/public.ts'
import type { ModelBinding, ModelService } from '../model/public.ts'
import type { RuntimeControl } from '../runtime/public.ts'
import { type AgentContent, binding } from './agent-content.ts'
import { type Bindings, direct, fields, view } from './bindings.ts'
import { requireSponsor } from './funding.ts'
import { ReleaseStore } from './store.generated.ts'

export type Selection = {
  basis: Views['GrantGetView']
  release: Views['AgentReleaseView']
  config: Json
  executor: Actor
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
  return (
    ['agent_id', 'target_kind', 'target_id', 'purpose', 'payer', 'sponsor_space', 'accepted_fields'] as const
  ).every((key) => a.basis[key] === b.basis[key])
}
export class Deployments {
  readonly #releaseStore: ReleaseStore
  static readonly ROUTES: Routes = {
    deployments: ['activate', 'setDefault', 'pilot', 'stop', 'list'],
    agents: ['available', 'resolveRoute'],
  }
  private readonly db: Database
  private readonly access: Access
  private readonly assets: AgentContent
  private readonly bindings: Bindings
  private readonly models: ModelService
  private readonly runtime: RuntimeControl
  private readonly enterprise: Enterprise | null
  constructor(
    db: Database,
    access: Access,
    assets: AgentContent,
    bindings: Bindings,
    models: ModelService,
    runtime: RuntimeControl,
  ) {
    this.#releaseStore = new ReleaseStore(db)
    this.db = db
    this.access = access
    this.assets = assets
    this.bindings = bindings
    this.models = models
    this.runtime = runtime
    this.enterprise = assets.enterprise
  }

  async handle(a: Actor, op: string, input: Json) {
    if (op.startsWith('agents.')) {
      const resolve = op === 'agents.resolveRoute'
      const read = () =>
        this.db.transaction(() => {
          this.access.require(a, op)
          if (resolve) {
            only(input, 'agentId', 'version', 'basisId')
            return [this.resolve(a, input, 'chat').summary()]
          }
          only(input, 'basisIds')
          const keys = 'basisIds' in input ? ids(input, 'basisIds', 100) : null
          return this.visible(a, null, 'chat', keys).map((item) => item.summary())
        })
      let items = read()
      if (this.enterprise && items.some((item) => Array.isArray(item.tools) && item.tools.length)) {
        const allowed = await this.enterprise.checkOffers(a, items)
        items = read().filter(allowed)
      }
      if ('basisIds' in input) return { items: items.map(({ basisId, title }) => ({ basisId, title })) }
      return resolve ? found(items[0]) : { items }
    }
    if (op === 'deployments.list')
      return this.db.transaction(() => {
        this.access.require(a, op)
        shape(input)
        return {
          items: this.bindings
            .list(a)
            .filter((row) => this.bindings.audience(a, row) && row.state !== 'pending')
            .map((row) => {
              const item = view(row)
              if (row.automatic != null) item.automatic = row.automatic === 1
              if (row.activated_ms != null) item.activatedMs = row.activated_ms
              if (row.stopped_ms != null) item.stoppedMs = row.stopped_ms
              if (row.finish_until != null) item.finishUntil = row.finish_until
              for (const type of ['default', 'pilot']) {
                const route = this.selected(a, row.agent_id, type)
                item[type + 'Revision'] = route?.revision ?? 0
                if (route?.basis_id !== row.basis_id) continue
                if (type === 'pilot') {
                  if (route.baseline == null || requiredColumn(route.expires_ms) <= Date.now()) continue
                  item.pilotExpiresMs = route.expires_ms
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
  private selected(a: Actor, agent: string, type: string) {
    return this.#releaseStore.grantSelection({
      tenantId: a.tenant,
      agentId: agent,
      spaceId: a.space,
      kind: type,
    })
  }

  // A selection created before revision tracking has to be confirmed again.
  private live(a: Actor, route: Views['GrantSelectionView']) {
    try {
      const target = this.bindings.get(a.tenant, route.basis_id)
      this.bindings.current(a, target, false)
      if (route.basis_rev !== target.revision) return false
      if (route.kind === 'default') return true
      if (!route.baseline || requiredColumn(route.expires_ms) <= Date.now()) return false
      const baseline = this.bindings.get(a.tenant, route.baseline)
      this.bindings.current(a, baseline, false)
      return route.baseline_rev === baseline.revision
    } catch (error) {
      if (!(error instanceof Failure) || error.status >= 500) throw error
      return false
    }
  }

  private named(a: Actor, pilot: Views['GrantSelectionView']) {
    return this.#releaseStore.grantIsPilot({
      tenantId: a.tenant,
      basisId: pilot.basis_id,
      revision: pilot.revision,
      memberId: a.actor,
      membershipEpoch: this.access.member(a, space(a)),
      personHash: this.access.person(a.tenant, a.actor),
    })
  }

  checkFollowUp(a: Actor, session: Views['ChatGetView']) {
    requireSponsor(this.#releaseStore, this.access, this.bindings.get(a.tenant, session.basis_id))
    if (session.choice_kind !== 'pilot') return
    const pilot = this.selected(a, session.agent_id, 'pilot')
    if (
      !pilot ||
      pilot.revision !== session.choice_revision ||
      pilot.basis_id !== session.basis_id ||
      requiredColumn(session.pilot_expires_ms) <= Date.now() ||
      !this.live(a, pilot) ||
      !this.named(a, pilot)
    )
      throw new Failure(409, 'ROUTE_CHANGED')
  }

  private deploy(a: Actor, op: string, input: Json) {
    const { db, access, bindings } = this,
      t = a.tenant,
      key = id(input, 'basisId')
    const row = bindings.get(t, key)
    bindings.receiver(a, row)
    const now = Date.now()
    if (op === 'deployments.activate') {
      write(input, 'basisId', 'automatic')
      const next = revision(input, row.revision)
      changed(
        this.#releaseStore.grantChange({
          state: 'active',
          tenantId: t,
          basisId: key,
          revision: next - 1,
          previousState: 'accepted',
        }),
      )
      changed(
        this.#releaseStore.grantScope({
          tenantId: t,
          basisId: key,
          automatic: bool(input, 'automatic') ? 1 : 0,
          activatedMs: now,
        }),
      )
      const selected = this.current(a, key, row.purpose, false)
      bindings.deploymentChanged(a, selected.basis)
      return selected.summary()
    }
    if (op === 'deployments.stop') {
      write(input, 'basisId', 'finishUntil')
      const next = revision(input, row.revision),
        until = 'finishUntil' in input ? positive(input, 'finishUntil') : now
      if (until > row.expires_ms || until < now) throw Failure.invalid()
      changed(this.#releaseStore.grantStop({ stoppedMs: now, finishUntil: until, tenantId: t, basisId: key }))
      changed(
        this.#releaseStore.grantChange({
          state: 'stopped',
          tenantId: t,
          basisId: key,
          revision: next - 1,
          previousState: 'active',
        }),
      )
      if (db.enabled('capabilities')) bindings.deploymentChanged(a, bindings.get(t, key))
      return { basisId: key, revision: next, state: 'stopped' }
    }
    const pilot = op === 'deployments.pilot'
    if (pilot) write(input, 'basisId', 'members', 'expiresMs')
    else if (op === 'deployments.setDefault') write(input, 'basisId')
    else throw Failure.invisible()
    if (direct(row) || row.purpose !== 'chat') throw Failure.forbidden()
    const target = this.current(a, key, 'chat', false)
    if (row.automatic !== 1) throw conflict()
    const type = pilot ? 'pilot' : 'default',
      agent = target.agent
    if (pilot) {
      const prior = this.#releaseStore.grantCurrentPilot({ tenantId: t, agentId: agent })
      if (prior && requiredColumn(prior.expires_ms) > now) throw new Failure(409, 'PILOT_EXISTS')
      this.#releaseStore.grantClearPilot({ tenantId: t, agentId: agent, expiresMs: now })
    }
    const next = revision(input, this.selected(a, agent, type)?.revision ?? 0)
    let baseline = null,
      baselineRevision = null,
      expires = null
    if (pilot) {
      const main = found(this.selected(a, agent, 'default'))
      baseline = main.basis_id
      const base = this.current(a, baseline, 'chat', false)
      baselineRevision = base.basis.revision
      if (main.basis_rev !== baselineRevision || !equivalent(base, target) || base.version === target.version)
        throw conflict()
      expires = positive(input, 'expiresMs')
      if (expires <= now || expires > Math.min(row.expires_ms, base.basis.expires_ms)) throw Failure.invalid()
      const members = ids(input, 'members', 100),
        people = new Set<string>()
      if (!members.length) throw Failure.invalid()
      for (const member of members) {
        const relation = this.#releaseStore.grantMember({ tenantId: t, spaceId: space(a), memberId: member })
        if (
          !relation ||
          !access.eligible(t, member, 'jobs.submit') ||
          !access.eligible(t, member, 'models.use')
        )
          throw Failure.forbidden()
        const person = access.person(t, member)
        if (people.has(person)) throw Failure.invalid()
        people.add(person)
        changed(
          this.#releaseStore.grantPilot({
            tenantId: t,
            basisId: key,
            revision: next,
            memberId: member,
            membershipEpoch: relation.membership_epoch,
            personHash: person,
          }),
        )
      }
    }
    changed(
      this.#releaseStore.grantSelect({
        tenantId: t,
        agentId: agent,
        spaceId: space(a),
        kind: type,
        revision: next,
        basisId: key,
        baseline,
        expiresMs: expires,
        changedMs: now,
        basisRev: row.revision,
        baselineRev: baselineRevision,
      }),
    )
    return { basisId: key, kind: type, revision: next }
  }

  current(a: Actor, key: string, purpose: string, continuing: boolean) {
    return this.checked(a, this.bindings.get(a.tenant, key), purpose, continuing)
  }
  private checked(a: Actor, row: Views['GrantGetView'], purpose: string, continuing: boolean): Selection {
    this.bindings.current(a, row, continuing)
    const selected = this.inspect(a, row, purpose)
    const { executor, release } = selected
    if (this.runtime.requireEnvironment(executor, release.environment_id) !== release.environment_rev)
      throw Failure.forbidden()
    this.models.authorize(a, selected.model, 'chat')
    return selected
  }
  receipt(a: Actor, key: string, purpose: string) {
    const row = this.bindings.get(a.tenant, key)
    this.bindings.receipt(a, row)
    const selected = this.inspect(a, row, purpose)
    this.models.checkReceiptGrant(a, selected.model)
    return selected
  }
  private inspect(a: Actor, row: Views['GrantGetView'], purpose: string): Selection {
    const { access, assets } = this,
      t = a.tenant
    if (row.purpose !== purpose) throw Failure.forbidden()
    const agent = row.agent_id,
      version = row.version
    const release = found(this.#releaseStore.agentRelease({ tenantId: t, agentId: agent, version }))
    const source = release.space_id,
      publisher = release.publisher
    const author = this.#releaseStore.grantMember({ tenantId: t, spaceId: source, memberId: publisher })
    if (
      !author ||
      author.membership_epoch !== release.member_epoch ||
      author.identity_epoch !== release.identity_epoch ||
      !access.eligible(t, publisher, 'agents.publish')
    )
      throw Failure.forbidden()
    const config = assets.config(a, release)
    const executor: Actor = {
      tenant: t,
      actor: publisher,
      space: source,
      sessionId: '',
      identityEpoch: author.identity_epoch,
      node: false,
    }
    assets.instructions(a, source, config)
    const model = { ...binding(source, agent, config), basisId: row.basis_id }
    const empty = (value: unknown) => value === undefined || (Array.isArray(value) && value.length === 0)
    const deliverable =
      row.target_kind === 'space' &&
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
      id: row.basis_id,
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
  visible(a: Actor, agent: string | null, purpose: string, keys: string[] | null = null) {
    const items: Selection[] = []
    for (const row of this.#releaseStore.grantVisible({
      tenantId: a.tenant,
      basisIds: keys === null ? null : JSON.stringify(keys),
      purpose,
      targetId: a.space,
      targetIdAlternative: a.actor,
    })) {
      if (agent !== null && agent !== row.agent_id) continue
      try {
        items.push(this.checked(a, row, purpose, false))
      } catch (error) {
        if (!(error instanceof Failure) || error.status >= 500) throw error
      }
    }
    return items
  }
  resolve(a: Actor, input: Json, purpose: string) {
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
      options.some((item) => !equivalent(first, item) || item.basis.automatic !== 1)
    )
      throw new Failure(409, 'ROUTE_REQUIRED')
    const pilot = this.selected(a, agent, 'pilot')
    if (pilot?.baseline && requiredColumn(pilot.expires_ms) > Date.now() && this.named(a, pilot)) {
      const baseline = options.find((item) => item.id === pilot.baseline)
      const target = options.find((item) => item.id === pilot.basis_id)
      if (
        !baseline ||
        !target ||
        pilot.basis_rev !== target.basis.revision ||
        pilot.baseline_rev !== baseline.basis.revision
      )
        throw new Failure(409, 'NO_ROUTE')
      return routed(target, {
        kind: 'pilot',
        revision: pilot.revision,
        expiresMs: requiredColumn(pilot.expires_ms),
      })
    }
    const selected = this.selected(a, agent, 'default')
    if (selected) {
      const base = options.find((item) => item.id === selected.basis_id)
      if (!base || selected.basis_rev !== base.basis.revision) throw new Failure(409, 'NO_ROUTE')
      return routed(base, { kind: 'default', revision: selected.revision })
    }
    if (options.length === 1) return routed(first, { kind: 'only', revision: 0 })
    throw new Failure(409, 'ROUTE_REQUIRED')
  }

  published(q: Readonly<{ tenantId: string; agentId: string; version: number }>) {
    return this.#releaseStore.agentRelease(q)
  }

  grant(tenant: string, basis: string) {
    return this.bindings.get(tenant, basis)
  }

  eligibleMember(q: Readonly<{ tenantId: string; spaceId: string; memberId: string }>) {
    return this.#releaseStore.grantMember(q)
  }
}
