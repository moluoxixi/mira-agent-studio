import type { CapabilityDescription, CapabilityPath, CapabilityRef } from '@mira/contracts/capabilities'
import type { Views } from '../core/public.ts'
import { Failure, changed, hash, space, type Actor, type Database } from '../core/public.ts'
import { CapabilitiesStore } from './store.generated.ts'

type Offer = Views['CatalogGetView']
type Grant = Views['GrantGetView']
type Release = Views['AgentReleaseView']
type Projection = Views['CapabilityGetView']
export type Source = {
  tenantId: string
  sourceInstallation: string
  sourceEpoch: string
  sourceSpace: string
}
export type Fact = Source & {
  kind: string
  resourceId: string
  version: number
  targetSpace: string
  deliveryMode: string
  referenceId: string
  referenceVersion: number
  title: string
  digest: string
}

function source(db: Database, a: Actor, sourceSpace: string): Source {
  return { tenantId: a.tenant, sourceInstallation: db.config.installationId, sourceEpoch: '1', sourceSpace }
}

function identity(fact: Fact) {
  const scopeId = hash(fact.deliveryMode, fact.targetSpace, fact.referenceId, String(fact.referenceVersion))
  const capabilityId = hash(
    'capability',
    fact.sourceInstallation,
    fact.tenantId,
    fact.sourceSpace,
    fact.kind,
    fact.resourceId,
    String(fact.version),
    scopeId,
  )
  return { scopeId, capabilityId }
}

export const capabilityPageSize = 100

export function capabilityBatch(db: Database, tenantId: string, ids: string[]) {
  if (ids.length > capabilityPageSize) throw Failure.unavailable()
  const prior = new Map<string, Projection>()
  if (ids.length) {
    const rows = new CapabilitiesStore(db).capabilityBatch({ tenantId, capabilityIds: JSON.stringify(ids) })
    for (const row of rows) prior.set(row.capability_id, row)
  }
  return prior
}

export function recordSnapshot(db: Database, tenantId: string, facts: Fact[]) {
  const ids = facts.map((fact) => identity(fact).capabilityId)
  const prior = capabilityBatch(db, tenantId, ids)
  const store = new CapabilitiesStore(db)
  const now = Date.now()
  for (const [i, fact] of facts.entries()) {
    if (fact.tenantId !== tenantId) throw Failure.invisible()
    if (db.enabled('capabilities')) writeFact(store, fact, true, false, now, prior.get(ids[i]) ?? null)
  }
}

// Called inside the source transaction, or after validating a complete gateway event.
export function recordCapability(
  db: Database,
  fact: Fact,
  active: boolean,
  refresh = false,
  changedMs = Date.now(),
) {
  if (db.enabled('capabilities')) writeFact(new CapabilitiesStore(db), fact, active, refresh, changedMs)
}

function writeFact(
  store: CapabilitiesStore,
  fact: Fact,
  active: boolean,
  refresh: boolean,
  changedMs: number,
  known?: Projection | null,
) {
  const { tenantId, sourceInstallation, sourceEpoch, sourceSpace, kind } = fact
  const { capabilityId, scopeId } = identity(fact)
  const state = active ? 'active' : 'revoked'
  // A missing row in a complete snapshot page is already known to be absent.
  const prior = known === undefined ? store.capabilityGet({ tenantId, capabilityId }) : known
  if (prior) {
    if (prior.tenant_id !== tenantId || prior.capability_id !== capabilityId) throw Failure.invisible()
    if (prior.source_epoch !== sourceEpoch || prior.digest !== fact.digest || prior.title !== fact.title)
      throw Failure.mismatch()
    if (prior.state === state && !refresh) return
    if (prior.state !== 'active') throw Failure.mismatch()
  }
  const revision = (prior?.revision ?? 0) + 1
  changed(store.capabilityPut({ ...fact, capabilityId, scopeId, state, revision, changedMs }))
  const eventId = hash('capability-event', capabilityId, String(revision))
  changed(
    store.capabilityAppend({
      tenantId,
      sourceInstallation,
      sourceEpoch,
      sourceSpace,
      eventId,
      capabilityId,
      revision,
      kind,
      state,
      occurredMs: changedMs,
      digest: hash(eventId, state, fact.digest),
    }),
  )
}

export function localFact(
  db: Database,
  a: Actor,
  kind: string,
  resourceId: string,
  version: number,
  title: string,
  digest: string,
): Fact {
  const targetSpace = space(a)
  return {
    ...source(db, a, targetSpace),
    kind,
    resourceId,
    version,
    title,
    digest,
    targetSpace,
    deliveryMode: 'local',
    referenceId: resourceId,
    referenceVersion: version,
  }
}
export function offerFact(db: Database, a: Actor, row: Offer): Fact {
  return {
    ...source(db, a, row.space_id),
    kind: row.kind,
    resourceId: row.asset_id,
    version: row.revision,
    title: row.title,
    digest: row.asset_digest,
    targetSpace: row.target_id,
    deliveryMode: row.delivery_mode,
    referenceId: row.item_id,
    referenceVersion: row.revision,
  }
}
export function knowledgeFact(
  db: Database,
  a: Actor,
  resourceId: string,
  version: number,
  targetSpace: string,
  check: { source: { title: string }; digest: string },
): Fact {
  return {
    ...source(db, a, '@tenant'),
    kind: 'knowledge',
    resourceId,
    version,
    title: check.source.title,
    digest: check.digest,
    targetSpace,
    deliveryMode: 'knowledge',
    referenceId: resourceId,
    referenceVersion: version,
  }
}
export function deploymentFact(db: Database, a: Actor, row: Grant, release: Release): Fact {
  return {
    ...source(db, a, row.source),
    kind: 'agent',
    resourceId: row.agent_id,
    version: row.version,
    title: release.title,
    digest: release.digest,
    targetSpace: row.target_kind === 'member' ? '@personal' : row.target_id,
    deliveryMode: 'deployment',
    referenceId: row.basis_id,
    referenceVersion: row.version,
  }
}

export function withdrawCapabilities(
  db: Database,
  a: Actor,
  sourceSpace: string,
  kind: string,
  resourceId: string,
  version: number,
) {
  if (!db.enabled('capabilities') || !version) return
  const filter = { ...source(db, a, sourceSpace), kind, resourceId, version }
  const time = Date.now()
  let after = ''
  const store = new CapabilitiesStore(db)
  for (;;) {
    const rows = store.capabilityScopes({ ...filter, after })
    for (const row of rows) {
      writeFact(
        store,
        {
          ...filter,
          targetSpace: row.target_space,
          deliveryMode: row.delivery_mode,
          referenceId: row.reference_id,
          referenceVersion: row.reference_version,
          title: row.title,
          digest: row.digest,
        },
        false,
        false,
        time,
        row,
      )
      after = row.capability_id
    }
    if (rows.length < capabilityPageSize) return
  }
}

// The source was checked by this request. A projected fact alone cannot authorize a description.
export function summary(
  db: Database,
  fact: Fact,
  ref: CapabilityRef,
  path: CapabilityPath,
  bind = false,
  request = false,
  copy = false,
): CapabilityDescription {
  const { capabilityId } = identity(fact)
  const row = new CapabilitiesStore(db).capabilityGet({ tenantId: fact.tenantId, capabilityId })
  if (row && (row.state !== 'active' || row.digest !== fact.digest || row.source_epoch !== fact.sourceEpoch))
    throw Failure.invisible()
  return {
    capabilityId,
    ref,
    definition: { title: fact.title, digest: fact.digest },
    description: { title: fact.title, revision: row?.revision ?? 1 },
    access: { path, bind, request, copy },
  }
}

export function reference(
  row: Pick<
    Projection,
    'kind' | 'version' | 'resource_id' | 'delivery_mode' | 'reference_id' | 'reference_version'
  >,
): CapabilityRef {
  const { kind, version, resource_id: id, reference_id: ref } = row
  switch (kind) {
    case 'skill':
    case 'soul':
      return row.delivery_mode === 'local' ? { kind, id, version } : { kind, itemId: ref, version }
    case 'agent':
      return row.delivery_mode === 'deployment' ? { kind, id, version, basisId: ref } : { kind, id, version }
    case 'service':
    case 'knowledge':
      return { kind, id, version }
    case 'tool':
      return { kind, id, version, serviceId: ref, serviceVersion: row.reference_version }
    default:
      throw Failure.unavailable()
  }
}
