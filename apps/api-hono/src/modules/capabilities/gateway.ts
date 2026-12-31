import type { CapabilityDescription, CapabilityRef } from '@mira/contracts/capabilities'
import type { Access } from '../access/public.ts'
import {
  Failure,
  asObject,
  bool,
  changed,
  choice,
  digest,
  hash,
  id,
  list,
  positive,
  shape,
  space,
  string,
  text,
  type Actor,
  type Database,
  type Json,
} from '../core/public.ts'
import type { Enterprise } from '../enterprise/public.ts'
import { Onboarding } from '../onboarding/public.ts'
import { recordCapability, summary, type Fact, type Source } from './events.ts'
import { CapabilitiesStore } from './store.generated.ts'

const eventPageSize = 50
const lookupBatchSize = 50

type Remote = Extract<CapabilityRef, { kind: 'tool' }> | { kind: 'service'; id: string; version: number }

function token(node: Json, key: string) {
  const value = id(node, key)
  if (value.length !== 43) throw Failure.malformed()
  return value
}

function fact(source: Source, service: string, revision: number, tool: Json | null, digest: string): Fact {
  const resourceId = tool ? id(tool, 'name') : service
  return {
    ...source,
    kind: tool ? 'tool' : 'service',
    resourceId,
    version: tool ? positive(tool, 'toolVersion') : revision,
    title: tool ? text(tool, 'title', 256) : resourceId,
    targetSpace: source.sourceSpace,
    deliveryMode: 'gateway',
    referenceId: service,
    referenceVersion: revision,
    digest,
  }
}

// Events travel only over the installed gateway channel. A receipt and all its scope changes commit together.
function deliver(
  db: Database,
  store: CapabilitiesStore,
  source: Source,
  client: string,
  sequence: number,
  event: Json,
) {
  shape(
    event,
    'tenant',
    'installation',
    'space',
    'sourceEpoch',
    'sequence',
    'eventId',
    'serviceId',
    'version',
    'digest',
    'state',
    'occurredAt',
    'tools',
  )
  if (
    id(event, 'tenant') !== source.tenantId ||
    id(event, 'installation') !== client ||
    id(event, 'space') !== source.sourceSpace ||
    token(event, 'sourceEpoch') !== source.sourceEpoch ||
    positive(event, 'sequence') !== sequence
  )
    throw Failure.mismatch()
  const eventId = token(event, 'eventId'),
    sum = digest(event)
  const prior = store.capabilityReceipt({ ...source, sequence })
  if (prior) {
    if (prior.source_epoch !== source.sourceEpoch || prior.event_id !== eventId || prior.digest !== sum)
      throw Failure.mismatch()
    return
  }
  const service = id(event, 'serviceId'),
    version = positive(event, 'version'),
    occurred = positive(event, 'occurredAt')
  const active = choice(event, 'state', 'published', 'retired') === 'published'
  recordCapability(db, fact(source, service, version, null, token(event, 'digest')), active, false, occurred)
  const names = new Set<string>()
  for (const item of list(event, 'tools', 8)) {
    const tool = asObject(item)
    shape(tool, 'name', 'title', 'toolVersion', 'definitionDigest')
    const name = id(tool, 'name')
    if (names.has(name)) throw Failure.mismatch()
    names.add(name)
    recordCapability(
      db,
      fact(source, service, version, tool, token(tool, 'definitionDigest')),
      active,
      false,
      occurred,
    )
  }
  if (!names.size) throw Failure.malformed()
  changed(store.capabilityReceive({ ...source, sequence, eventId, digest: sum }))
}

export class CapabilityGateway {
  readonly #capabilitiesStore: CapabilitiesStore
  readonly db: Database
  readonly access: Access
  readonly enterprise: Enterprise
  constructor(db: Database, access: Access, enterprise: Enterprise) {
    this.#capabilitiesStore = new CapabilitiesStore(db)
    this.db = db
    this.access = access
    this.enterprise = enterprise
  }
  private source(a: Actor) {
    const endpoint = this.enterprise.endpoint(a)
    const sourceInstallation = hash(
      'gateway',
      this.db.config.installationId,
      endpoint.origin,
      endpoint.client,
    )
    return { tenantId: a.tenant, sourceInstallation, sourceSpace: space(a) }
  }
  private guard(a: Actor) {
    this.access.require(a, 'capabilities.describe')
    this.access.require(a, 'enterprise.read')
    this.access.require(a, 'onboarding.readResult')
    return this.access.member(a, space(a))
  }
  async sync(a: Actor) {
    const endpoint = this.enterprise.endpoint(a)
    const scope = this.source(a)
    const request = this.db.transaction(() => {
      const membershipEpoch = this.guard(a)
      const head = this.#capabilitiesStore.capabilityHead(scope)
      const input = head ? { sourceEpoch: head.source_epoch, after: head.sequence } : { after: 0 }
      return { ...endpoint.context(a), op: 'events', identityEpoch: a.identityEpoch, membershipEpoch, input }
    })
    const page = await endpoint.post('onboarding', request)
    return this.db.transaction(() => {
      if (this.guard(a) !== request.membershipEpoch) throw Failure.forbidden()
      shape(page, 'sourceEpoch', 'events', 'more')
      const sourceEpoch = token(page, 'sourceEpoch')
      if (request.input.sourceEpoch && request.input.sourceEpoch !== sourceEpoch) throw Failure.mismatch()
      const events = list(page, 'events', eventPageSize)
      const more = bool(page, 'more')
      if (more && events.length !== eventPageSize) throw Failure.mismatch()
      let sequence = request.input.after
      for (const event of events)
        deliver(
          this.db,
          this.#capabilitiesStore,
          { ...scope, sourceEpoch },
          endpoint.client,
          ++sequence,
          asObject(event),
        )
      return more
    })
  }
  async describe(a: Actor, ref: Remote, lookupOnly: boolean): Promise<CapabilityDescription> {
    const serviceId = ref.kind === 'tool' ? ref.serviceId : ref.id
    const version = ref.kind === 'tool' ? ref.serviceVersion : ref.version
    const scope = this.source(a)
    const epoch = this.db.transaction(() => this.guard(a))
    if (!lookupOnly) {
      try {
        await this.sync(a)
      } catch (error) {
        // Delayed delivery is safe only when G itself authorizes the exact version.
        if (!(error instanceof Failure) || ![503, 504].includes(error.status)) throw error
      }
    }
    const endpoint = new Onboarding(this.db, this.access, this.enterprise)
    const response = await endpoint.handle(a, 'onboarding.readResult', { serviceId, version })
    return this.db.transaction(() => {
      if (this.guard(a) !== epoch) throw Failure.forbidden()
      return this.result(a, ref, response, { ...scope, sourceEpoch: this.head(a) })
    })
  }
  private head(a: Actor) {
    return this.#capabilitiesStore.capabilityHead(this.source(a))?.source_epoch ?? 'pending'
  }
  private result(a: Actor, ref: Remote, response: Json, source: Source): CapabilityDescription {
    const serviceId = ref.kind === 'tool' ? ref.serviceId : ref.id
    const version = ref.kind === 'tool' ? ref.serviceVersion : ref.version
    if (
      string(response, 'state') !== 'published' ||
      id(response, 'serviceId') !== serviceId ||
      positive(response, 'version') !== version
    )
      throw Failure.mismatch()
    const root = fact(source, serviceId, version, null, token(response, 'digest'))
    if (ref.kind === 'service') return summary(this.db, root, ref, 'gateway')
    for (const value of list(response, 'tools', 8)) {
      const item = asObject(value)
      if (id(item, 'name') !== ref.id || positive(item, 'toolVersion') !== ref.version) continue
      const target = fact(source, serviceId, version, item, token(item, 'definitionDigest'))
      const bind =
        bool(response, 'canBind') &&
        this.db.enabled('release') &&
        this.access.permissions(a).has('agents.save')
      const result = summary(this.db, target, ref, 'gateway', bind, !bind)
      const title = text(item, 'title', 256)
      const fields = list(item, 'fields', 24).map((field) => id(asObject(field), 'name'))
      if (!fields.length || fields.length !== new Set(fields).size) throw Failure.malformed()
      result.definition = {
        title,
        digest: target.digest,
        action: text(item, 'action', 96),
        effect: choice(item, 'effect', 'read', 'write'),
        fields,
      }
      result.description.title = title
      return result
    }
    throw Failure.invisible()
  }

  async lookup(a: Actor, refs: CapabilityRef[]) {
    const endpoint = this.enterprise.endpoint(a)
    const groups = new Map<string, { serviceId: string; version: number; refs: Remote[] }>()
    for (const ref of refs) {
      if (ref.kind !== 'service' && ref.kind !== 'tool') throw Failure.invalid()
      const remote: Remote = ref.kind === 'tool' ? ref : { kind: 'service', id: ref.id, version: ref.version }
      const serviceId = remote.kind === 'tool' ? remote.serviceId : remote.id
      const version = remote.kind === 'tool' ? remote.serviceVersion : remote.version
      const key = serviceId + ':' + version
      const group = groups.get(key) ?? { serviceId, version, refs: [] }
      group.refs.push(remote)
      groups.set(key, group)
    }
    const result = new Map<string, CapabilityDescription>()
    const membershipEpoch = this.db.transaction(() => this.guard(a))
    const rows = [...groups.values()]
    for (let i = 0; i < rows.length; i += lookupBatchSize) {
      const references = rows
        .slice(i, i + lookupBatchSize)
        .map(({ serviceId, version }) => ({ serviceId, version }))
      const pending = new Set(references.map((ref) => ref.serviceId + ':' + ref.version))
      const response = await endpoint.post('onboarding', {
        ...endpoint.context(a),
        op: 'lookup',
        identityEpoch: a.identityEpoch,
        membershipEpoch,
        input: { references },
      })
      this.db.transaction(() => {
        if (this.guard(a) !== membershipEpoch) throw Failure.forbidden()
        shape(response, 'items')
        const source = { ...this.source(a), sourceEpoch: this.head(a) }
        for (const value of list(response, 'items', references.length)) {
          const item = asObject(value)
          const key = id(item, 'serviceId') + ':' + positive(item, 'version')
          const group = groups.get(key)
          if (!group || !pending.delete(key)) throw Failure.mismatch()
          for (const ref of group.refs) {
            const view = this.result(a, ref, item, source)
            result.set(view.capabilityId, view)
          }
        }
      })
    }
    return result
  }
}
