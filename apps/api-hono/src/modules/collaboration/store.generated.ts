// Generated from spec/control/domains/*/queries.json by db03-manifest.mjs. Do not edit.
import type { BoundStatements } from '../core/public.ts'

const views = {
  CollabLinksView: { tenant_id: 'text', agent_id: 'text', version: 'int', position: 'int', other_agent: 'text', other_version: 'int', basis_id: 'text', grant_rev: 'int', mandatory: 'int', fields: 'text', result_type: 'text' },
  CollabRootView: { tenant_id: 'text', space_id: 'text', job_id: 'text', workspace_id: 'text', identity_epoch: 'int', membership_epoch: 'int', environment_id: 'text?', consumer_space: 'text?', created_ms: 'int', not_before_ms: 'int', job_state: 'text', owner_id: 'text', session_id: 'text', suite_id: 'text', revision: 'int', synthetic: 'int', scope_hash: 'text', writer_epoch: 'int', check_no: 'int', active_check: 'int', probe: 'int', exclude_node: 'text?', provider: 'text', engine: 'text', timeout_seconds: 'int', reserve_seconds: 'int', idle_seconds: 'int', proof_expires: 'int', version: 'int', copy_id: 'text?', thread_id: 'text?', native_offset: 'int?', digest: 'text?', size_bytes: 'int?', run_id: 'text', node_id: 'text', state: 'text', deadline_ms: 'int', instance_id: 'text', resource_key: 'text', acquired_epoch: 'int', ended_ms: 'int?', job_epoch: 'int', job_lease: 'text', job_until: 'int', job_end: 'int?', instance_epoch: 'int', instance_lease: 'text', instance_until: 'int', instance_end: 'int?', allocation_id: 'text', provider_receipt: 'text?', owner_kind: 'text', owner_epoch: 'int', holder_id: 'text', expires_ms: 'int', hold_until_ms: 'int', rev: 'int', mount_id: 'text', candidate_id: 'text', base_version: 'int', issued_writer: 'int', writer_end: 'int?', finish_kind: 'text?' },
  CollabPreviousView: { tenant_id: 'text', delegation_id: 'text', job_id: 'text?', step_id: 'text', ordinal: 'int', parent_run: 'text?', root_run: 'text?', kind: 'text', actor: 'text', target: 'text', version: 'int', basis_id: 'text', request_hash: 'text', message_id: 'text', child_run: 'text?', child_space: 'text?', state: 'text', created_ms: 'int', deadline_ms: 'int', result_id: 'text?' },
  CollabItemsView: { tenant_id: 'text', delegation_id: 'text', job_id: 'text?', step_id: 'text', ordinal: 'int', parent_run: 'text?', root_run: 'text?', kind: 'text', actor: 'text', target: 'text', version: 'int', basis_id: 'text', request_hash: 'text', message_id: 'text', child_run: 'text?', child_space: 'text?', state: 'text', created_ms: 'int', deadline_ms: 'int', result_id: 'text?', ended_ms: 'int?', amount_e8: 'int' },
  CollabChildView: { tenant_id: 'text', delegation_id: 'text', job_id: 'text?', step_id: 'text', ordinal: 'int', parent_run: 'text?', root_run: 'text?', kind: 'text', actor: 'text', target: 'text', version: 'int', basis_id: 'text', request_hash: 'text', message_id: 'text', child_run: 'text?', child_space: 'text?', state: 'text', created_ms: 'int', deadline_ms: 'int', consumer_space: 'text?', instance_id: 'text', resource_key: 'text', lease_id: 'text', rev: 'int', owner_epoch: 'int', outcome: 'text?', cleaned_ms: 'int?' },
  CollabStaleView: { delegation_id: 'text' },
  CollabWaitView: { step_id: 'text', expires_ms: 'int', delegation_id: 'text' },
  CollabParentView: { amount_e8: 'int', instances: 'int', released: 'int' },
  CollabCostOriginsView: { origin: 'text?', uncertain: 'int' },
  CollabTraceOwnersView: { job_id: 'text', root_run: 'text' },
} as const

export class CollaborationStore {
  readonly #db: BoundStatements
  constructor(db: BoundStatements) { this.#db = db }
  collabLink(q: Readonly<{ tenantId: string, agentId: string, version: number, position: number, otherAgent: string, otherVersion: number, basisId: string, grantRev: number, mandatory: number, fields: string }>) {
    return this.#db.writeBound('collab.link', 'tenant text int int text int text int int text', [q.tenantId, q.agentId, q.version, q.position, q.otherAgent, q.otherVersion, q.basisId, q.grantRev, q.mandatory, q.fields])
  }
  collabLinks(q: Readonly<{ tenantId: string, agentId: string, version: number }>) {
    return this.#db.listBound('collab.links', 'tenant text int', [q.tenantId, q.agentId, q.version], views.CollabLinksView)
  }
  collabRoot(q: Readonly<{ tenantId: string, jobId: string, nowMs: number }>) {
    return this.#db.readBound('collab.root', 'tenant text int', [q.tenantId, q.jobId, q.nowMs], views.CollabRootView)
  }
  collabStart(q: Readonly<{ tenantId: string, delegationId: string, jobId: string | null, stepId: string, ordinal: number, parentRun: string | null, rootRun: string | null, kind: string, actor: string, target: string, version: number, basisId: string, requestHash: string, messageId: string, childRun: string | null, childSpace: string | null, state: string, createdMs: number, deadlineMs: number }>) {
    return this.#db.writeBound('collab.start', 'tenant text text? text int text? text? text text text int text text text text? text? text int int', [q.tenantId, q.delegationId, q.jobId, q.stepId, q.ordinal, q.parentRun, q.rootRun, q.kind, q.actor, q.target, q.version, q.basisId, q.requestHash, q.messageId, q.childRun, q.childSpace, q.state, q.createdMs, q.deadlineMs])
  }
  collabReceipt(q: Readonly<{ tenantId: string, delegationId: string, revision: number, state: string, resultId: string | null, remoteTask: string | null, contextId: string | null, receivedMs: number }>) {
    return this.#db.writeBound('collab.receipt', 'tenant text int text text? text? text? int', [q.tenantId, q.delegationId, q.revision, q.state, q.resultId, q.remoteTask, q.contextId, q.receivedMs])
  }
  collabChange(q: Readonly<{ state: string, tenantId: string, delegationId: string, previousState: string }>) {
    return this.#db.writeBound('collab.change', 'text tenant text text', [q.state, q.tenantId, q.delegationId, q.previousState])
  }
  collabPrevious(q: Readonly<{ tenantId: string, jobId: string | null, stepId: string, ordinal: number }>) {
    return this.#db.readBound('collab.previous', 'tenant text? text int', [q.tenantId, q.jobId, q.stepId, q.ordinal], views.CollabPreviousView)
  }
  collabItems(q: Readonly<{ tenantId: string, jobId: string | null }>) {
    return this.#db.listBound('collab.items', 'tenant text?', [q.tenantId, q.jobId], views.CollabItemsView)
  }
  collabChild(q: Readonly<{ tenantId: string, delegationId: string }>) {
    return this.#db.readBound('collab.child', 'tenant text', [q.tenantId, q.delegationId], views.CollabChildView)
  }
  collabStale(q: Readonly<{ tenantId: string, deadlineMs: number }>) {
    return this.#db.listBound('collab.stale', 'tenant int', [q.tenantId, q.deadlineMs], views.CollabStaleView)
  }
  collabPause(q: Readonly<{ stepId: string, savedMs: number, expiresMs: number, tenantId: string, delegationId: string }>) {
    return this.#db.writeBound('collab.pause', 'text int int tenant text', [q.stepId, q.savedMs, q.expiresMs, q.tenantId, q.delegationId])
  }
  collabWait(q: Readonly<{ tenantId: string, jobId: string | null }>) {
    return this.#db.readBound('collab.wait', 'tenant text?', [q.tenantId, q.jobId], views.CollabWaitView)
  }
  collabConsume(q: Readonly<{ resumedMs: number | null, tenantId: string, delegationId: string, expiresMs: number }>) {
    return this.#db.writeBound('collab.consume', 'int? tenant text int', [q.resumedMs, q.tenantId, q.delegationId, q.expiresMs])
  }
  collabResume(q: Readonly<{ rootRun: string | null, parentRun: string | null, childRun: string | null, deadlineMs: number, tenantId: string, delegationId: string, childSpace: string }>) {
    return this.#db.writeBound('collab.resume', 'text? text? text? int tenant text text', [q.rootRun, q.parentRun, q.childRun, q.deadlineMs, q.tenantId, q.delegationId, q.childSpace])
  }
  collabParent(q: Readonly<{ tenantId: string, jobId: string }>) {
    return this.#db.readBound('collab.parent', 'tenant text', [q.tenantId, q.jobId], views.CollabParentView)
  }
  collabCostOrigins(q: Readonly<{ tenantId: string, jobId: string | null }>) {
    return this.#db.listBound('collab.costOrigins', 'tenant text?', [q.tenantId, q.jobId], views.CollabCostOriginsView)
  }
  collabTraceOwners(q: Readonly<{ tenantId: string, delegationId: string | null, origin: string }>) {
    return this.#db.listBound('collab.traceOwners', 'tenant text? tenant text', [q.tenantId, q.delegationId, q.tenantId, q.origin], views.CollabTraceOwnersView)
  }
}
