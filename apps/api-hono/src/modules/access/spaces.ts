import type { Views } from '../core/public.ts'
import {
  Database,
  Failure,
  changed,
  choice,
  conflict,
  found,
  hash,
  id,
  only,
  positive,
  shape,
  text,
  type Actor,
  type Json,
  type Routes,
} from '../core/public.ts'
import type { AccessPolicy } from './access.ts'
import type { DeliveryProof } from './delivery.ts'
import { Directory } from './directory.ts'
import { AccessStore } from './store.generated.ts'
import { Switch } from './switch.ts'

function page<K extends string, T extends Record<K, string>>(rows: T[], key: K): Json {
  const result: Json = { items: rows.slice(0, 100) }
  if (rows.length > 100) result.next = rows[99][key]
  return result
}

export class Spaces {
  readonly #accessStore: AccessStore
  readonly routes: Routes
  private readonly db: Database
  private readonly access: AccessPolicy
  private readonly directory?: Directory
  constructor(db: Database, access: AccessPolicy) {
    this.#accessStore = new AccessStore(db)
    this.db = db
    this.access = access
    if (db.enabled('sp1')) this.directory = new Directory(db, access)
    this.routes = {
      audit: ['list'],
      integration: ['status'],
      spaces: [
        'list',
        'members',
        'candidates',
        'create',
        'rename',
        'add',
        'remove',
        'role',
        'transfer',
        'appoint',
        ...(db.enabled('sp1') ? ['mode/preview', 'mode/commit', 'mode/cancel'] : []),
      ],
    }
  }
  directoryRequest(request: Request, proof: DeliveryProof) {
    if (!this.directory) throw Failure.invisible()
    return request.method === 'GET' ? this.directory.status(request, proof) : this.directory.receive(proof)
  }
  handle(actor: Actor, op: string, input: Json) {
    if (this.directory && op.startsWith('spaces.mode.'))
      return new Switch(this.db, this.access, this.directory).handle(actor, op, input)
    if (
      ['spaces.list', 'spaces.members', 'spaces.candidates', 'audit.list', 'integration.status'].includes(op)
    )
      return this.db.transaction(() => this.read(actor, op, input))
    return this.access.command(actor, op, input, () => this.change(actor, op, input))
  }
  private read(actor: Actor, op: string, input: Json) {
    const { access } = this
    const { tenant } = actor
    access.require(actor, op)
    const permissions = access.permissions(actor)
    const admin = permissions.has('spaces.create')
    const after = Object.hasOwn(input, 'after') ? id(input, 'after') : ''
    if (op === 'audit.list') {
      const trace = (row: Views['AccessAuditListView']) =>
        hash(tenant, row.actor, row.action, row.request_id, row.digest)
      return {
        items: access
          .history(
            input,
            (occurredMs) => this.#accessStore.accessAuditList({ tenantId: tenant, occurredMs }),
            (occurredMs) => this.#accessStore.accessAuditListAt({ tenantId: tenant, occurredMs }),
            trace,
          )
          .map((row) => ({
            occurredMs: row.occurred_ms,
            actor: row.actor,
            action: row.action,
            traceId: trace(row),
          })),
      }
    }
    if (op === 'spaces.candidates') {
      only(input, 'after')
      const rows = this.#accessStore.accessCandidates({ tenantId: tenant, memberId: after })
      const result = page(rows, 'actor')
      result.items = rows
        .slice(0, 100)
        .map((row) => ({ actor: row.actor }))
        .filter((item) => access.knownHuman(tenant, item.actor))
      return result
    }
    const st = found(this.#accessStore.spaceSettings({ tenantId: tenant }))
    if (op === 'integration.status') {
      shape(input)
      const binding = this.#accessStore.identityBinding({ tenantId: tenant })
      const config = access.config.tenants.find((item) => item.tenant === tenant)
      return {
        tenant,
        source: binding ? 'enterprise' : access.rehearsal() ? 'rehearsal' : 'unconfigured',
        authorityEpoch: binding?.epoch ?? 0,
        events: !!config?.identityEvents,
        directory: !!config?.spaceEvents,
        gap: st.identity_gap,
        frozen: st.identity_frozen === 1,
      }
    }
    if (op === 'spaces.list') {
      only(input, 'after')
      const result = page(
        this.#accessStore.spaceList({
          memberId: actor.actor,
          validUntil: Date.now(),
          tenantId: tenant,
          spaceId: after,
          admin: Number(admin),
        }),
        'spaceId',
      )
      Object.assign(result, {
        mode: st.space_mode,
        modeEpoch: st.mode_epoch,
        settingsRevision: st.settings_rev,
        validUntil: st.valid_until,
        gap: st.gap,
      })
      const canReview = permissions.has('spaces.mode') || permissions.has('spaces.mode.review')
      if (canReview && st.space_mode === 'push')
        result.repairFrom = `SP1-${st.mode_epoch}-${st.checkpoint_seq}`
      if (canReview && st.manifest_ref !== null) {
        const previewId = st.manifest_ref
        const pending = access.load(tenant, 'space.preview', previewId)
        pending.proposedByMe = access.person(tenant, actor.actor) === pending.proposer
        for (const name of ['proposer', 'actor', 'identityEpoch']) delete pending[name]
        result.pending = { ...pending, previewId }
      }
      return result
    }
    only(input, 'spaceId', 'after')
    const space = id(input, 'spaceId')
    found(this.#accessStore.spaceGet({ tenantId: tenant, spaceId: space }))
    if (!admin) access.member(actor, space)
    return page(
      this.#accessStore.spaceMembers({ tenantId: tenant, spaceId: space, memberId: after }),
      'actor',
    )
  }
  private eligible(tenant: string, actor: string) {
    if (
      !this.access.knownHuman(tenant, actor) ||
      this.#accessStore.accessCurrent({ tenantId: tenant, memberId: actor })?.node !== 0
    )
      throw Failure.forbidden()
  }
  private change(actor: Actor, op: string, input: Json) {
    const { access } = this
    const { tenant } = actor
    const st = found(this.#accessStore.spaceSettings({ tenantId: tenant }))
    if (
      st.space_mode === 'push' &&
      (!['spaces.role', 'spaces.transfer', 'spaces.appoint'].includes(op) ||
        st.valid_until <= Date.now() ||
        st.gap !== null)
    )
      throw Failure.forbidden()
    if (op === 'spaces.create') {
      shape(input, 'requestId', 'name', 'owner')
      const owner = id(input, 'owner')
      this.eligible(tenant, owner)
      const spaceId = Database.id()
      changed(this.#accessStore.spaceCreate({ tenantId: tenant, spaceId, name: text(input, 'name', 120) }))
      changed(this.#accessStore.spaceAdd({ tenantId: tenant, spaceId, memberId: owner }))
      changed(this.#accessStore.spaceRole({ role: 'owner', tenantId: tenant, spaceId, memberId: owner }))
      return { spaceId, revision: 1 }
    }
    const spaceId = id(input, 'spaceId')
    const space = found(this.#accessStore.spaceGet({ tenantId: tenant, spaceId }))
    if (space.source_gap !== null) throw Failure.forbidden()
    const revision = positive(input, 'expectedRevision')
    if (space.revision !== revision) throw conflict()
    let state = space.state,
      name = space.name
    const owner = actor.actor === space.owner
    const pending = state === 'unclaimed'
    if (state === 'disabled' || (pending && !['spaces.appoint', 'spaces.add', 'spaces.remove'].includes(op)))
      throw Failure.forbidden()
    const keys = ['requestId', 'spaceId', 'expectedRevision']
    if (op === 'spaces.rename') {
      shape(input, ...keys, 'name')
      name = text(input, 'name', 120)
    } else {
      const target = id(input, 'actor')
      shape(input, ...keys, 'actor', ...(op === 'spaces.role' ? ['role'] : []))
      if (op !== 'spaces.remove') this.eligible(tenant, target)
      const relation = this.#accessStore.spaceActiveMember({ tenantId: tenant, spaceId, memberId: target })
      if (op !== 'spaces.add' && !relation) throw Failure.invisible()
      switch (op) {
        case 'spaces.add':
          if (pending) access.require(actor, 'spaces.appoint')
          changed(this.#accessStore.spaceAdd({ tenantId: tenant, spaceId, memberId: target }))
          break
        case 'spaces.remove':
          changed(this.#accessStore.spaceRemove({ tenantId: tenant, spaceId, memberId: target }))
          if (target === space.owner) state = 'unclaimed'
          break
        case 'spaces.role': {
          const role = choice(input, 'role', 'manager', 'developer', 'member')
          if (
            access.person(tenant, target) === access.person(tenant, actor.actor) ||
            target === space.owner ||
            (!owner && (role === 'manager' || relation?.role === 'manager'))
          )
            throw Failure.forbidden()
          changed(this.#accessStore.spaceRole({ role, tenantId: tenant, spaceId, memberId: target }))
          break
        }
        case 'spaces.appoint':
        case 'spaces.transfer': {
          const appoint = op === 'spaces.appoint'
          if (
            access.person(tenant, target) === access.person(tenant, actor.actor) ||
            appoint !== pending ||
            (!appoint && !owner)
          )
            throw Failure.forbidden()
          if (!appoint) {
            access.handover(
              actor,
              'space',
              spaceId,
              actor.actor,
              target,
              revision + 1,
              id(input, 'requestId'),
            )
            changed(
              this.#accessStore.spaceRole({
                role: 'member',
                tenantId: tenant,
                spaceId,
                memberId: actor.actor,
              }),
            )
          }
          changed(this.#accessStore.spaceRole({ role: 'owner', tenantId: tenant, spaceId, memberId: target }))
          state = 'active'
          break
        }
        default:
          throw Failure.invisible()
      }
    }
    changed(this.#accessStore.spaceRevise({ name, state, tenantId: tenant, spaceId, revision }))
    return { spaceId, revision: revision + 1, state }
  }
}
