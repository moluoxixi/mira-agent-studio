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
  type Db03Actor,
  type Json,
  type Routes,
  type Row,
} from '../core/public.ts'
import type { Db03Access } from './access.ts'
import { Directory } from './directory.ts'
import type { DeliveryProof } from './delivery.ts'
import { Switch } from './switch.ts'

function page(rows: Row[], key: string): Json {
  const result: Json = { items: rows.slice(0, 100).map((row) => row.fields) }
  if (rows.length > 100) result.next = rows[99].text(key)
  return result
}

export class Spaces {
  readonly routes: Routes
  private readonly db: Database
  private readonly access: Db03Access
  private readonly directory?: Directory
  constructor(db: Database, access: Db03Access) {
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
  handle(actor: Db03Actor, op: string, input: Json) {
    if (this.directory && op.startsWith('spaces.mode.'))
      return new Switch(this.db, this.access, this.directory).handle(actor, op, input)
    if (
      ['spaces.list', 'spaces.members', 'spaces.candidates', 'audit.list', 'integration.status'].includes(op)
    )
      return this.db.transaction(() => this.read(actor, op, input))
    return this.access.command(actor, op, input, () => this.change(actor, op, input))
  }
  private read(actor: Db03Actor, op: string, input: Json) {
    const { db, access } = this
    const { tenant } = actor
    access.require(actor, op)
    const permissions = access.permissions(actor)
    const admin = permissions.has('spaces.create')
    const after = Object.hasOwn(input, 'after') ? id(input, 'after') : ''
    if (op === 'audit.list') {
      const trace = (row: Row) =>
        hash(tenant, row.text('actor'), row.text('action'), row.text('request_id'), row.text('digest'))
      return {
        items: access.history('access.auditList', tenant, input, trace).map((row) => ({
          occurredMs: row.number('occurred_ms'),
          actor: row.text('actor'),
          action: row.text('action'),
          traceId: trace(row),
        })),
      }
    }
    if (op === 'spaces.candidates') {
      only(input, 'after')
      const rows = db.all('access.candidates', tenant, after)
      const result = page(rows, 'actor')
      result.items = rows
        .slice(0, 100)
        .map((row) => ({ actor: row.text('actor') }))
        .filter((item) => access.knownHuman(tenant, item.actor))
      return result
    }
    const st = found(db.one('space.settings', tenant))
    if (op === 'integration.status') {
      shape(input)
      const binding = db.one('identity.binding', tenant)
      const config = access.config.tenants.find((item) => item.tenant === tenant)
      return {
        tenant,
        source: binding ? 'enterprise' : access.rehearsal() ? 'rehearsal' : 'unconfigured',
        authorityEpoch: binding?.number('epoch') ?? 0,
        events: !!config?.identityEvents,
        directory: !!config?.spaceEvents,
        gap: st.number('identity_gap'),
        frozen: st.number('identity_frozen') === 1,
      }
    }
    if (op === 'spaces.list') {
      only(input, 'after')
      const result = page(
        db.all('space.list', actor.actor, Date.now(), tenant, after, Number(admin), actor.actor),
        'spaceId',
      )
      Object.assign(result, {
        mode: st.text('space_mode'),
        modeEpoch: st.number('mode_epoch'),
        settingsRevision: st.number('settings_rev'),
        validUntil: st.number('valid_until'),
        gap: st.fields.gap,
      })
      const canReview = permissions.has('spaces.mode') || permissions.has('spaces.mode.review')
      if (canReview && st.text('space_mode') === 'push')
        result.repairFrom = `SP1-${st.number('mode_epoch')}-${st.number('checkpoint_seq')}`
      if (canReview && st.fields.manifest_ref !== null) {
        const previewId = st.text('manifest_ref')
        const pending = access.load(tenant, 'space.preview', previewId)
        pending.proposedByMe = access.person(tenant, actor.actor) === pending.proposer
        for (const name of ['proposer', 'actor', 'identityEpoch']) delete pending[name]
        result.pending = { ...pending, previewId }
      }
      return result
    }
    only(input, 'spaceId', 'after')
    const space = id(input, 'spaceId')
    found(db.one('space.get', tenant, space))
    if (!admin) access.member(actor, space)
    return page(db.all('space.members', tenant, space, after), 'actor')
  }
  private eligible(tenant: string, actor: string) {
    if (
      !this.access.knownHuman(tenant, actor) ||
      this.db.one('access.current', tenant, actor)?.number('node') !== 0
    )
      throw Failure.forbidden()
  }
  private change(actor: Db03Actor, op: string, input: Json) {
    const { db, access } = this
    const { tenant } = actor
    const st = found(db.one('space.settings', tenant))
    if (
      st.text('space_mode') === 'push' &&
      (!['spaces.role', 'spaces.transfer', 'spaces.appoint'].includes(op) ||
        st.number('valid_until') <= Date.now() ||
        st.fields.gap !== null)
    )
      throw Failure.forbidden()
    if (op === 'spaces.create') {
      shape(input, 'requestId', 'name', 'owner')
      const owner = id(input, 'owner')
      this.eligible(tenant, owner)
      const spaceId = Database.id()
      changed(db.update('space.create', tenant, spaceId, text(input, 'name', 120)))
      changed(db.update('space.add', tenant, spaceId, owner))
      changed(db.update('space.role', 'owner', tenant, spaceId, owner))
      return { spaceId, revision: 1 }
    }
    const spaceId = id(input, 'spaceId')
    const space = found(db.one('space.get', tenant, spaceId))
    if (space.fields.source_gap !== null) throw Failure.forbidden()
    const revision = positive(input, 'expectedRevision')
    if (space.number('revision') !== revision) throw conflict()
    let state = space.text('state'),
      name = space.text('name')
    const owner = actor.actor === space.fields.owner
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
      const relation = db.one('space.activeMember', tenant, spaceId, target)
      if (op !== 'spaces.add' && !relation) throw Failure.invisible()
      switch (op) {
        case 'spaces.add':
          if (pending) access.require(actor, 'spaces.appoint')
          changed(db.update('space.add', tenant, spaceId, target))
          break
        case 'spaces.remove':
          changed(db.update('space.remove', tenant, spaceId, target))
          if (target === space.fields.owner) state = 'unclaimed'
          break
        case 'spaces.role': {
          const role = choice(input, 'role', 'manager', 'developer', 'member')
          if (
            access.person(tenant, target) === access.person(tenant, actor.actor) ||
            target === space.fields.owner ||
            (!owner && (role === 'manager' || relation?.text('role') === 'manager'))
          )
            throw Failure.forbidden()
          changed(db.update('space.role', role, tenant, spaceId, target))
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
            changed(db.update('space.role', 'member', tenant, spaceId, actor.actor))
          }
          changed(db.update('space.role', 'owner', tenant, spaceId, target))
          state = 'active'
          break
        }
        default:
          throw Failure.invisible()
      }
    }
    changed(db.update('space.revise', name, state, tenant, spaceId, revision))
    return { spaceId, revision: revision + 1, state }
  }
}
