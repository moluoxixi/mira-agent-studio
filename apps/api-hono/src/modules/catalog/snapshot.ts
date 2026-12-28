import { capabilityPageSize, recordSnapshot, type Fact } from '../capabilities/public.ts'
import { changed, Failure, id, text, type Database, type Json } from '../core/public.ts'

type LoadRow = { position: number }
const policyMatch = 1

// Each family owns its cursor. A restart cannot reset a watermark or recreate a withdrawn fact.
export function snapshot(db: Database, tenant: Json) {
  const tenantId = id(tenant, 'tenant')
  const source = { tenantId, sourceInstallation: db.config.installationId, sourceEpoch: '1' }
  const store = db.catalog
  let more = false
  function page<T extends LoadRow>(
    family: string,
    fetch: (key: { tenantId: string; after: number }) => T[],
    project: (row: T) => Fact | undefined,
  ) {
    const key = { tenantId, family }
    const mark = store.indexLoad(key)
    if (mark?.finished) return
    const after = mark?.position ?? 0
    const items = fetch({ tenantId, after })
    recordSnapshot(
      db,
      tenantId,
      items.map(project).filter((fact) => fact !== undefined),
    )
    const full = items.length === capabilityPageSize
    if (full) more = true
    changed(
      store.indexAdvance({
        ...key,
        position: items.at(-1)?.position ?? after,
        finished: full ? 0 : 1,
      }),
    )
  }
  if (!store.indexLoad({ tenantId, family: 'events' })) {
    store.indexDiscover({ tenantId })
    changed(store.indexAdvance({ tenantId, family: 'events', position: 0, finished: 1 }))
  }
  const local = (
    kind: string,
    sourceSpace: string,
    resourceId: string,
    version: number,
    title: string,
    digest: string,
  ) => ({
    ...source,
    kind,
    sourceSpace,
    resourceId,
    version,
    title,
    digest,
    targetSpace: sourceSpace,
    deliveryMode: 'local',
    referenceId: resourceId,
    referenceVersion: version,
  })
  if (db.enabled('content')) {
    for (const kind of ['skill', 'soul']) {
      page(kind, kind === 'skill' ? db.content.indexSkills : db.content.indexSouls, (r) =>
        local(kind, r.space_id, r.asset_id, r.revision, r.title, r.digest),
      )
    }
    page('offers', db.content.indexOffers, (item) => {
      if (item.expires_ms <= Date.now()) return
      if (item.matched !== policyMatch) throw Failure.invisible()
      return {
        ...source,
        sourceSpace: item.space_id,
        kind: item.kind,
        resourceId: item.asset_id,
        version: item.revision,
        title: item.title,
        digest: item.asset_digest,
        targetSpace: item.target_id,
        deliveryMode: item.delivery_mode,
        referenceId: item.item_id,
        referenceVersion: item.revision,
      }
    })
  }
  if (db.enabled('release')) {
    page('agents', db.release.indexAgents, (r) =>
      local('agent', r.space_id, r.agent_id, r.version, r.title, r.digest),
    )
    page('deployments', db.release.indexDeployments, (basis) => {
      if (basis.matched !== policyMatch) throw Failure.invisible()
      if (basis.automatic == null || basis.sponsor_revoked != null || basis.release_state !== 'active') return
      return {
        ...source,
        sourceSpace: basis.source,
        kind: 'agent',
        resourceId: basis.agent_id,
        version: basis.version,
        title: basis.title,
        digest: basis.digest,
        targetSpace: basis.target_kind === 'space' ? basis.target_id : '@personal',
        deliveryMode: 'deployment',
        referenceId: basis.basis_id,
        referenceVersion: basis.version,
      }
    })
  }
  if (db.enabled('knowledge')) {
    const sources = Array.isArray(tenant.knowledgeSources) ? tenant.knowledgeSources : []
    page('knowledge', db.knowledge.indexKnowledge, (r) => {
      const config = sources.find((entry) => entry.sourceId === r.source_id)
      if (!config || r.expires_ms <= Date.now()) return
      return {
        ...source,
        sourceSpace: '@tenant',
        kind: 'knowledge',
        resourceId: r.binding_id,
        version: r.revision,
        title: text(config, 'title', 120),
        digest: r.source_digest,
        targetSpace: r.space_id,
        deliveryMode: 'knowledge',
        referenceId: r.binding_id,
        referenceVersion: r.revision,
      }
    })
  }
  return more
}
