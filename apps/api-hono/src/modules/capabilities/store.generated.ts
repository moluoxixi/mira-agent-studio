// Generated from spec/control/domains/*/queries.json by db03-manifest.mjs. Do not edit.
import type { BoundStatements } from '../core/public.ts'

const views = {
  CapabilityGetView: { tenant_id: 'text', capability_id: 'text', source_installation: 'text', source_epoch: 'text', source_space: 'text', kind: 'text', resource_id: 'text', version: 'int', scope_id: 'text', target_space: 'text', reference_id: 'text', reference_version: 'int', delivery_mode: 'text', title: 'text', digest: 'text', state: 'text', revision: 'int', changed_ms: 'int' },
  CapabilityHeadView: { source_epoch: 'text', sequence: 'int' },
  CapabilityReceiptView: { source_epoch: 'text', sequence: 'int', event_id: 'text', digest: 'text' },
} as const

export class CapabilitiesStore {
  readonly #db: BoundStatements
  constructor(db: BoundStatements) { this.#db = db }
  capabilityGet(q: Readonly<{ tenantId: string, capabilityId: string }>) {
    return this.#db.readBound('capability.get', 'tenant text', [q.tenantId, q.capabilityId], views.CapabilityGetView)
  }
  capabilityBatch(q: Readonly<{ tenantId: string, capabilityIds: string }>) {
    return this.#db.listBound('capability.batch', 'tenant text', [q.tenantId, q.capabilityIds], views.CapabilityGetView)
  }
  capabilityPut(q: Readonly<{ tenantId: string, capabilityId: string, sourceInstallation: string, sourceEpoch: string, sourceSpace: string, kind: string, resourceId: string, version: number, scopeId: string, targetSpace: string, referenceId: string, referenceVersion: number, deliveryMode: string, title: string, digest: string, state: string, revision: number, changedMs: number }>) {
    return this.#db.writeBound('capability.put', 'tenant text text text text text text int text text text int text text text text int int text int int text int text text text text text int text text text text text int', [q.tenantId, q.capabilityId, q.sourceInstallation, q.sourceEpoch, q.sourceSpace, q.kind, q.resourceId, q.version, q.scopeId, q.targetSpace, q.referenceId, q.referenceVersion, q.deliveryMode, q.title, q.digest, q.state, q.revision, q.changedMs, q.state, q.revision, q.changedMs, q.referenceId, q.referenceVersion, q.sourceInstallation, q.sourceEpoch, q.sourceSpace, q.kind, q.resourceId, q.version, q.scopeId, q.targetSpace, q.deliveryMode, q.title, q.digest, q.revision])
  }
  capabilityAppend(q: Readonly<{ tenantId: string, sourceInstallation: string, sourceEpoch: string, sourceSpace: string, eventId: string, capabilityId: string, revision: number, kind: string, state: string, occurredMs: number, digest: string }>) {
    return this.#db.writeBound('capability.append', 'tenant text text text text text int text text int text tenant text text text tenant text text text text int text text', [q.tenantId, q.sourceInstallation, q.sourceEpoch, q.sourceSpace, q.eventId, q.capabilityId, q.revision, q.kind, q.state, q.occurredMs, q.digest, q.tenantId, q.sourceInstallation, q.sourceEpoch, q.sourceSpace, q.tenantId, q.sourceInstallation, q.sourceEpoch, q.sourceSpace, q.capabilityId, q.revision, q.kind, q.state])
  }
  capabilityHead(q: Readonly<{ tenantId: string, sourceInstallation: string, sourceSpace: string }>) {
    return this.#db.readBound('capability.head', 'tenant text text', [q.tenantId, q.sourceInstallation, q.sourceSpace], views.CapabilityHeadView)
  }
  capabilityReceipt(q: Readonly<{ tenantId: string, sourceInstallation: string, sourceSpace: string, sequence: number }>) {
    return this.#db.readBound('capability.receipt', 'tenant text text int', [q.tenantId, q.sourceInstallation, q.sourceSpace, q.sequence], views.CapabilityReceiptView)
  }
  capabilityReceive(q: Readonly<{ tenantId: string, sourceInstallation: string, sourceSpace: string, sourceEpoch: string, sequence: number, eventId: string, digest: string }>) {
    return this.#db.writeBound('capability.receive', 'tenant text text text int text text', [q.tenantId, q.sourceInstallation, q.sourceSpace, q.sourceEpoch, q.sequence, q.eventId, q.digest])
  }
  capabilityScopes(q: Readonly<{ tenantId: string, sourceInstallation: string, sourceSpace: string, kind: string, resourceId: string, version: number, after: string }>) {
    return this.#db.listBound('capability.scopes', 'tenant text int text text text text', [q.tenantId, q.resourceId, q.version, q.sourceInstallation, q.sourceSpace, q.kind, q.after], views.CapabilityGetView)
  }
}
