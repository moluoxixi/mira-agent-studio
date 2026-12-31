// Generated from spec/control/domains/*/queries.json by db03-manifest.mjs. Do not edit.
import type { BoundStatements } from '../core/public.ts'

const views = {
  IndexLoadView: { position: 'int', finished: 'int' },
  IndexStreamsView: { tenant_id: 'text', source_installation: 'text', source_epoch: 'text', source_space: 'text', sequence: 'int', head: 'int', state: 'text' },
  IndexEventsView: { sequence: 'int', capability_id: 'text', event_id: 'text', revision: 'int', state: 'text', kind: 'text', digest: 'text' },
  IndexScopeView: { revision: 'int', active: 'text', building: 'text', last_id: 'text', checked_ms: 'int', repairing: 'int' },
  IndexSnapshotView: { capability_id: 'text' },
  IndexDocumentView: { revision: 'int', description_digest: 'text', work_key: 'text?' },
  IndexInstalledView: { generation: 'text', target_space: 'text', revision: 'int', work_key: 'text?' },
  IndexOldView: { capability_id: 'text', generation: 'text', target_space: 'text', revision: 'int', work_key: 'text?' },
  IndexWorkView: { processed_ms: 'int' },
  IndexUsageView: { n: 'int' },
  IndexVectorView: { work_key: 'text', dimensions: 'int', payload: 'blob', digest: 'text' },
  IndexHitsView: { capability_id: 'text', work_key: 'text?', revision: 'int', kind: 'text', resource_id: 'text', version: 'int', reference_id: 'text', reference_version: 'int', delivery_mode: 'text', digest: 'text' },
  IndexBlockedView: { capability_id: 'text', revision: 'int', kind: 'text', resource_id: 'text', version: 'int', reference_id: 'text', reference_version: 'int', delivery_mode: 'text', digest: 'text' },
  IndexTokensView: { token_hash: 'text' },
  IndexHealthView: { watermark: 'int', head: 'int' },
} as const

export class CatalogStore {
  readonly #db: BoundStatements
  constructor(db: BoundStatements) { this.#db = db }
  indexLoad(q: Readonly<{ tenantId: string, family: string }>) {
    return this.#db.readBound('index.load', 'tenant text', [q.tenantId, q.family], views.IndexLoadView)
  }
  indexAdvance(q: Readonly<{ tenantId: string, family: string, position: number, finished: number }>) {
    return this.#db.writeBound('index.advance', 'tenant text int int', [q.tenantId, q.family, q.position, q.finished])
  }
  indexDiscover(q: Readonly<{ tenantId: string }>) {
    return this.#db.writeBound('index.discover', 'tenant', [q.tenantId])
  }
  indexStreams(q: Readonly<{ tenantId: string }>) {
    return this.#db.listBound('index.streams', 'tenant', [q.tenantId], views.IndexStreamsView)
  }
  indexEvents(q: Readonly<{ tenantId: string, sourceInstallation: string, sourceEpoch: string, sourceSpace: string, after: number }>) {
    return this.#db.listBound('index.events', 'tenant text text text int', [q.tenantId, q.sourceInstallation, q.sourceEpoch, q.sourceSpace, q.after], views.IndexEventsView)
  }
  indexCheckpoint(q: Readonly<{ tenantId: string, sourceInstallation: string, sourceEpoch: string, sourceSpace: string, previous: number, sequence: number, head: number, state: string, checkedMs: number }>) {
    return this.#db.writeBound('index.checkpoint', 'int text int tenant text text text int int', [q.sequence, q.state, q.checkedMs, q.tenantId, q.sourceInstallation, q.sourceEpoch, q.sourceSpace, q.head, q.previous])
  }
  indexScope(q: Readonly<{ tenantId: string, targetSpace: string }>) {
    return this.#db.readBound('index.scope', 'tenant text', [q.tenantId, q.targetSpace], views.IndexScopeView)
  }
  indexTrack(q: Readonly<{ tenantId: string, targetSpace: string, revision: number, active: string, building: string, lastId: string, checkedMs: number, repairing: number }>) {
    return this.#db.writeBound('index.track', 'tenant text int text text text int int', [q.tenantId, q.targetSpace, q.revision, q.active, q.building, q.lastId, q.repairing, q.checkedMs])
  }
  indexSnapshot(q: Readonly<{ tenantId: string, targetSpace: string, after: string }>) {
    return this.#db.listBound('index.snapshot', 'tenant text text', [q.tenantId, q.targetSpace, q.after], views.IndexSnapshotView)
  }
  indexDocument(q: Readonly<{ tenantId: string, capabilityId: string, generation: string }>) {
    return this.#db.readBound('index.document', 'tenant text text', [q.tenantId, q.capabilityId, q.generation], views.IndexDocumentView)
  }
  indexInstalled(q: Readonly<{ tenantId: string, capabilityId: string }>) {
    return this.#db.listBound('index.installed', 'tenant text', [q.tenantId, q.capabilityId], views.IndexInstalledView)
  }
  indexOld(q: Readonly<{ tenantId: string, targetSpace: string, generation: string }>) {
    return this.#db.listBound('index.old', 'tenant text text', [q.tenantId, q.targetSpace, q.generation], views.IndexOldView)
  }
  indexRemove(q: Readonly<{ tenantId: string, capabilityId: string, generation: string, revision: number }>) {
    return this.#db.writeBound('index.remove', 'tenant text text int', [q.tenantId, q.capabilityId, q.generation, q.revision])
  }
  indexCleanup(q: Readonly<{ tenantId: string, capabilityId: string, revision: number, generation: string, targetSpace: string, cleanedMs: number }>) {
    return this.#db.writeBound('index.cleanup', 'tenant text int text text int', [q.tenantId, q.capabilityId, q.revision, q.generation, q.targetSpace, q.cleanedMs])
  }
  indexWork(q: Readonly<{ tenantId: string, workKey: string }>) {
    return this.#db.readBound('index.work', 'tenant text', [q.tenantId, q.workKey], views.IndexWorkView)
  }
  indexUsage(q: Readonly<{ tenantId: string, targetSpace: string, generation: string }>) {
    return this.#db.readBound('index.usage', 'tenant text text', [q.tenantId, q.targetSpace, q.generation], views.IndexUsageView)
  }
  indexProcess(q: Readonly<{ tenantId: string, workKey: string, targetSpace: string, generation: string, processedMs: number, costE8: number }>) {
    return this.#db.writeBound('index.process', 'tenant text text text int int', [q.tenantId, q.workKey, q.targetSpace, q.generation, q.processedMs, q.costE8])
  }
  indexVector(q: Readonly<{ tenantId: string, workKey: string }>) {
    return this.#db.readBound('index.vector', 'tenant text', [q.tenantId, q.workKey], views.IndexVectorView)
  }
  indexVectors(q: Readonly<{ tenantId: string, targetSpace: string, workKeys: string }>) {
    return this.#db.listBound('index.vectors', 'tenant text text', [q.tenantId, q.targetSpace, q.workKeys], views.IndexVectorView)
  }
  indexEncode(q: Readonly<{ tenantId: string, workKey: string, dimensions: number, payload: Uint8Array, digest: string }>) {
    return this.#db.writeBound('index.encode', 'tenant text int blob text', [q.tenantId, q.workKey, q.dimensions, q.payload, q.digest])
  }
  indexErase(q: Readonly<{ tenantId: string, workKey: string }>) {
    return this.#db.writeBound('index.erase', 'tenant text tenant text', [q.tenantId, q.workKey, q.tenantId, q.workKey])
  }
  indexIndex(q: Readonly<{ tenantId: string, capabilityId: string, generation: string, targetSpace: string, revision: number, descriptionDigest: string, workKey: string | null, indexedMs: number }>) {
    return this.#db.writeBound('index.index', 'tenant text text text int text text? int', [q.tenantId, q.capabilityId, q.generation, q.targetSpace, q.revision, q.descriptionDigest, q.workKey, q.indexedMs])
  }
  indexPost(q: Readonly<{ tenantId: string, targetSpace: string, generation: string, tokenHash: string, capabilityId: string }>) {
    return this.#db.writeBound('index.post', 'tenant text text text text', [q.tenantId, q.targetSpace, q.generation, q.tokenHash, q.capabilityId])
  }
  indexHits(q: Readonly<{ tenantId: string, targetSpace: string, generation: string, tokenHash: string, kind: string, after: string }>) {
    return this.#db.listBound('index.hits', 'tenant text text text text text text', [q.tenantId, q.targetSpace, q.generation, q.tokenHash, q.kind, q.kind, q.after], views.IndexHitsView)
  }
  indexBlocked(q: Readonly<{ tenantId: string, targetSpace: string, kind: string, after: string }>) {
    return this.#db.listBound('index.blocked', 'tenant text text text text', [q.tenantId, q.targetSpace, q.kind, q.kind, q.after], views.IndexBlockedView)
  }
  indexRevoked(q: Readonly<{ tenantId: string, targetSpace: string }>) {
    return this.#db.listBound('index.revoked', 'tenant text', [q.tenantId, q.targetSpace], views.IndexOldView)
  }
  indexTokens(q: Readonly<{ tenantId: string, capabilityId: string, generation: string }>) {
    return this.#db.listBound('index.tokens', 'tenant text text', [q.tenantId, q.capabilityId, q.generation], views.IndexTokensView)
  }
  indexHealth(q: Readonly<{ tenantId: string, capabilityId: string }>) {
    return this.#db.readBound('index.health', 'tenant text', [q.tenantId, q.capabilityId], views.IndexHealthView)
  }
  indexCleaned(q: Readonly<{ tenantId: string, targetSpace: string, capabilityId: string }>) {
    return this.#db.readBound('index.cleaned', 'tenant text text', [q.tenantId, q.targetSpace, q.capabilityId], views.IndexUsageView)
  }
}
