// Generated from spec/control/domains/*/queries.json by db03-manifest.mjs. Do not edit.
import type { BoundStatements } from '../core/public.ts'

const views = {
  ConnHeadView: { tenant_id: 'text', connection_id: 'text', revision: 'int', state: 'text' },
  ConnVersionView: { tenant_id: 'text', connection_id: 'text', conn_rev: 'int', kind: 'text', target_ref: 'text', fingerprint: 'text', created_ms: 'int', state: 'text' },
  ConnListView: { id: 'text', version: 'int', revision: 'int', state: 'text', kind: 'text', createdMs: 'int' },
  ConnGrantView: { tenant_id: 'text', connection_id: 'text', conn_rev: 'int', space_id: 'text', purpose: 'text', agent_id: 'text', revision: 'int', state: 'text', expires_ms: 'int' },
  ConnGrantsView: { id: 'text', version: 'int', target: 'text', purpose: 'text', agentId: 'text', revision: 'int', state: 'text', expiresMs: 'int' },
  ConnImpactView: { id: 'text', version: 'int', connectionRevision: 'int', state: 'text' },
  ModelLastView: { revision: 'int' },
  ModelVersionView: { tenant_id: 'text', model_id: 'text', model_ver: 'int', connection_id: 'text', conn_rev: 'int', model: 'text', context_limit: 'int', max_output: 'int', digest: 'text', author: 'text', created_ms: 'int', evidence_id: 'text?', state: 'text' },
  ModelSettingsView: { default_model_id: 'text?', default_model_ver: 'int?', model_settings_rev: 'int' },
  ModelListView: { id: 'text', version: 'int', connectionId: 'text', connectionRevision: 'int', model: 'text', maxOutput: 'int', contextLimit: 'int', state: 'text', runId: 'text?' },
  ModelRunsView: { runId: 'text', id: 'text', version: 'int', state: 'text', createdMs: 'int' },
  ModelImpactView: { purpose: 'text', state: 'text', calls: 'int' },
  TestGetView: { tenant_id: 'text', run_id: 'text', kind: 'text', target_id: 'text', target_rev: 'int', digest: 'text', actor: 'text', space_id: 'text', state: 'text', created_ms: 'int', finished_ms: 'int?', proof_id: 'text?' },
  ModelDeliveryView: { tenant_id: 'text', origin: 'text', actor: 'text', space_id: 'text', purpose: 'text', model_id: 'text', model_ver: 'int', grant_rev: 'int', input_digest: 'text', state: 'text', response_id: 'text?', tokens: 'int?', created_ms: 'int', finished_ms: 'int?' },
  ModelPendingImpactView: { pending: 'int', heldE8: 'int' },
} as const

export class ModelStore {
  readonly #db: BoundStatements
  constructor(db: BoundStatements) { this.#db = db }
  connStart(q: Readonly<{ tenantId: string, connectionId: string }>) {
    return this.#db.writeBound('conn.start', 'tenant text', [q.tenantId, q.connectionId])
  }
  connHead(q: Readonly<{ tenantId: string, connectionId: string }>) {
    return this.#db.readBound('conn.head', 'tenant text', [q.tenantId, q.connectionId], views.ConnHeadView)
  }
  connSave(q: Readonly<{ tenantId: string, connectionId: string, connRev: number, kind: string, targetRef: string, fingerprint: string, createdMs: number }>) {
    return this.#db.writeBound('conn.save', 'tenant text int text text text int', [q.tenantId, q.connectionId, q.connRev, q.kind, q.targetRef, q.fingerprint, q.createdMs])
  }
  connChange(q: Readonly<{ state: string, tenantId: string, connectionId: string, revision: number }>) {
    return this.#db.writeBound('conn.change', 'text tenant text int', [q.state, q.tenantId, q.connectionId, q.revision])
  }
  connVersion(q: Readonly<{ tenantId: string, connectionId: string, connRev: number }>) {
    return this.#db.readBound('conn.version', 'tenant text int', [q.tenantId, q.connectionId, q.connRev], views.ConnVersionView)
  }
  connList(q: Readonly<{ tenantId: string }>) {
    return this.#db.listBound('conn.list', 'tenant', [q.tenantId], views.ConnListView)
  }
  connGrant(q: Readonly<{ tenantId: string, connectionId: string, connRev: number, spaceId: string, purpose: string, agentId: string }>) {
    return this.#db.readBound('conn.grant', 'tenant text int text text text', [q.tenantId, q.connectionId, q.connRev, q.spaceId, q.purpose, q.agentId], views.ConnGrantView)
  }
  connGrants(q: Readonly<{ tenantId: string }>) {
    return this.#db.listBound('conn.grants', 'tenant', [q.tenantId], views.ConnGrantsView)
  }
  connIssue(q: Readonly<{ tenantId: string, connectionId: string, connRev: number, spaceId: string, purpose: string, agentId: string, revision: number, state: string, expiresMs: number }>) {
    return this.#db.writeBound('conn.issue', 'tenant text int text text text int text int', [q.tenantId, q.connectionId, q.connRev, q.spaceId, q.purpose, q.agentId, q.revision, q.state, q.expiresMs])
  }
  connImpact(q: Readonly<{ tenantId: string, connectionId: string }>) {
    return this.#db.listBound('conn.impact', 'tenant text', [q.tenantId, q.connectionId], views.ConnImpactView)
  }
  connClear(q: Readonly<{ tenantId: string, connectionId: string }>) {
    return this.#db.writeBound('conn.clear', 'tenant text', [q.tenantId, q.connectionId])
  }
  modelSave(q: Readonly<{ tenantId: string, modelId: string, modelVer: number, connectionId: string, connRev: number, model: string, contextLimit: number, maxOutput: number, digest: string, author: string, createdMs: number }>) {
    return this.#db.writeBound('model.save', 'tenant text int text int text int int text text int', [q.tenantId, q.modelId, q.modelVer, q.connectionId, q.connRev, q.model, q.contextLimit, q.maxOutput, q.digest, q.author, q.createdMs])
  }
  modelLast(q: Readonly<{ tenantId: string, modelId: string }>) {
    return this.#db.readBound('model.last', 'tenant text', [q.tenantId, q.modelId], views.ModelLastView)
  }
  modelVersion(q: Readonly<{ tenantId: string, modelId: string, modelVer: number }>) {
    return this.#db.readBound('model.version', 'tenant text int', [q.tenantId, q.modelId, q.modelVer], views.ModelVersionView)
  }
  modelChange(q: Readonly<{ state: string, evidenceId: string | null, tenantId: string, modelId: string, modelVer: number, previousState: string }>) {
    return this.#db.writeBound('model.change', 'text text? tenant text int text', [q.state, q.evidenceId, q.tenantId, q.modelId, q.modelVer, q.previousState])
  }
  modelSettings(q: Readonly<{ tenantId: string }>) {
    return this.#db.readBound('model.settings', 'tenant', [q.tenantId], views.ModelSettingsView)
  }
  modelChoose(q: Readonly<{ defaultModelId: string | null, defaultModelVer: number | null, tenantId: string, modelSettingsRev: number }>) {
    return this.#db.writeBound('model.choose', 'text? int? tenant int', [q.defaultModelId, q.defaultModelVer, q.tenantId, q.modelSettingsRev])
  }
  modelClear(q: Readonly<{ tenantId: string, defaultModelId: string, defaultModelVer: number }>) {
    return this.#db.writeBound('model.clear', 'tenant text int', [q.tenantId, q.defaultModelId, q.defaultModelVer])
  }
  modelList(q: Readonly<{ tenantId: string }>) {
    return this.#db.listBound('model.list', 'tenant', [q.tenantId], views.ModelListView)
  }
  modelRuns(q: Readonly<{ tenantId: string }>) {
    return this.#db.listBound('model.runs', 'tenant', [q.tenantId], views.ModelRunsView)
  }
  modelImpact(q: Readonly<{ tenantId: string, modelId: string, modelVer: number }>) {
    return this.#db.listBound('model.impact', 'tenant text int', [q.tenantId, q.modelId, q.modelVer], views.ModelImpactView)
  }
  testStart(q: Readonly<{ tenantId: string, runId: string, kind: string, targetId: string, targetRev: number, digest: string, actor: string, spaceId: string, createdMs: number }>) {
    return this.#db.writeBound('test.start', 'tenant text text text int text text text int', [q.tenantId, q.runId, q.kind, q.targetId, q.targetRev, q.digest, q.actor, q.spaceId, q.createdMs])
  }
  testFinish(q: Readonly<{ state: string, finishedMs: number | null, proofId: string | null, tenantId: string, runId: string }>) {
    return this.#db.writeBound('test.finish', 'text int? text? tenant text', [q.state, q.finishedMs, q.proofId, q.tenantId, q.runId])
  }
  testGet(q: Readonly<{ tenantId: string, runId: string, kind: string }>) {
    return this.#db.readBound('test.get', 'tenant text text', [q.tenantId, q.runId, q.kind], views.TestGetView)
  }
  testAllocate(q: Readonly<{ tenantId: string, runId: string, allocationId: string, environmentId: string, revision: number, createdMs: number }>) {
    return this.#db.writeBound('test.allocate', 'tenant text text text int int', [q.tenantId, q.runId, q.allocationId, q.environmentId, q.revision, q.createdMs])
  }
  testRelease(q: Readonly<{ releasedMs: number | null, tenantId: string, runId: string }>) {
    return this.#db.writeBound('test.release', 'int? tenant text', [q.releasedMs, q.tenantId, q.runId])
  }
  modelDeliver(q: Readonly<{ tenantId: string, origin: string, actor: string, spaceId: string, purpose: string, modelId: string, modelVer: number, grantRev: number, inputDigest: string, createdMs: number }>) {
    return this.#db.writeBound('model.deliver', 'tenant text text text text text int int text int', [q.tenantId, q.origin, q.actor, q.spaceId, q.purpose, q.modelId, q.modelVer, q.grantRev, q.inputDigest, q.createdMs])
  }
  modelFinish(q: Readonly<{ state: string, responseId: string | null, tokens: number | null, finishedMs: number | null, tenantId: string, origin: string }>) {
    return this.#db.writeBound('model.finish', 'text text? int? int? tenant text', [q.state, q.responseId, q.tokens, q.finishedMs, q.tenantId, q.origin])
  }
  modelDelivery(q: Readonly<{ tenantId: string, origin: string }>) {
    return this.#db.readBound('model.delivery', 'tenant text', [q.tenantId, q.origin], views.ModelDeliveryView)
  }
  modelPendingImpact(q: Readonly<{ tenantId: string, modelId: string, modelVer: number }>) {
    return this.#db.readBound('model.pendingImpact', 'tenant text int', [q.tenantId, q.modelId, q.modelVer], views.ModelPendingImpactView)
  }
  modelInterrupted(q: Readonly<{ finishedMs: number | null, tenantId: string }>) {
    return this.#db.writeBound('model.interrupted', 'int? tenant', [q.finishedMs, q.tenantId])
  }
}
