// Generated from spec/control/domains/*/queries.json by db03-manifest.mjs. Do not edit.
import type { BoundStatements } from '../core/public.ts'

const views = {
  RuntimeLatestView: { tenant_id: 'text', space_id: 'text', suite_id: 'text', revision: 'int', scope_hash: 'text', timeout_seconds: 'int', reserve_seconds: 'int', idle_seconds: 'int', provider: 'text', engine: 'text', evidence: 'text', proof_hash: 'text', expires_ms: 'int', check_no: 'int', action: 'text?', released_check: 'int?', sequence: 'int', allowed_sequence: 'int?' },
  RuntimeBindingsView: { environmentId: 'text', suiteId: 'text', tenant_id: 'text', space_id: 'text', suite_id: 'text', revision: 'int', scope_hash: 'text', timeout_seconds: 'int', reserve_seconds: 'int', idle_seconds: 'int', provider: 'text', engine: 'text', evidence: 'text', proof_hash: 'text', expires_ms: 'int', check_no: 'int', action: 'text?', released_check: 'int?', sequence: 'int', allowed_sequence: 'int?' },
  RuntimeWorkspaceView: { created_order: 'int', tenant_id: 'text', space_id: 'text', workspace_id: 'text', owner_id: 'text', session_id: 'text', suite_id: 'text', revision: 'int', synthetic: 'int', scope_hash: 'text', writer_epoch: 'int', check_no: 'int', head_version: 'int', checkpoint_state: 'text' },
  RuntimeJobView: { tenant_id: 'text', space_id: 'text', job_id: 'text', workspace_id: 'text', identity_epoch: 'int', membership_epoch: 'int', environment_id: 'text?', consumer_space: 'text?', state: 'text', created_ms: 'int', not_before_ms: 'int' },
  RuntimeResourcesView: { resourceKey: 'text', allocationId: 'text', state: 'text', ownerEpoch: 'int', expiresAt: 'int', holdUntil: 'int', revision: 'int' },
  RuntimeDisksView: { workspaceId: 'text', suiteId: 'text', revision: 'int', writerEpoch: 'int', headVersion: 'int', checkpointState: 'text' },
  RuntimeSelectView: { tenant_id: 'text', space_id: 'text', job_id: 'text', workspace_id: 'text', identity_epoch: 'int', membership_epoch: 'int', environment_id: 'text?', consumer_space: 'text?', created_ms: 'int', not_before_ms: 'int', job_state: 'text', owner_id: 'text', session_id: 'text', suite_id: 'text', revision: 'int', synthetic: 'int', scope_hash: 'text', writer_epoch: 'int', check_no: 'int', active_check: 'int', probe: 'int', exclude_node: 'text?', provider: 'text', engine: 'text', timeout_seconds: 'int', reserve_seconds: 'int', idle_seconds: 'int', proof_expires: 'int', version: 'int', copy_id: 'text?', thread_id: 'text?', native_offset: 'int?', digest: 'text?', size_bytes: 'int?' },
  RuntimeResourceView: { tenant_id: 'text', space_id: 'text', resource_key: 'text', workspace_id: 'text', allocation_id: 'text', provider_receipt: 'text?', owner_kind: 'text', owner_epoch: 'int', holder_id: 'text', expires_ms: 'int', hold_until_ms: 'int', rev: 'int', pool_id: 'text?' },
  RuntimeOccupiedView: { n: 'int' },
  RuntimeActiveView: { tenant_id: 'text', space_id: 'text', job_id: 'text', workspace_id: 'text', identity_epoch: 'int', membership_epoch: 'int', environment_id: 'text?', consumer_space: 'text?', created_ms: 'int', not_before_ms: 'int', job_state: 'text', owner_id: 'text', session_id: 'text', suite_id: 'text', revision: 'int', synthetic: 'int', scope_hash: 'text', writer_epoch: 'int', check_no: 'int', active_check: 'int', probe: 'int', exclude_node: 'text?', provider: 'text', engine: 'text', timeout_seconds: 'int', reserve_seconds: 'int', idle_seconds: 'int', proof_expires: 'int', version: 'int', copy_id: 'text?', thread_id: 'text?', native_offset: 'int?', digest: 'text?', size_bytes: 'int?', run_id: 'text', node_id: 'text', state: 'text', deadline_ms: 'int', instance_id: 'text', resource_key: 'text', acquired_epoch: 'int', ended_ms: 'int?', job_epoch: 'int', job_lease: 'text', job_until: 'int', job_end: 'int?', instance_epoch: 'int', instance_lease: 'text', instance_until: 'int', instance_end: 'int?', allocation_id: 'text', provider_receipt: 'text?', owner_kind: 'text', owner_epoch: 'int', holder_id: 'text', expires_ms: 'int', hold_until_ms: 'int', rev: 'int', mount_id: 'text', candidate_id: 'text', base_version: 'int', issued_writer: 'int', writer_end: 'int?', finish_kind: 'text?' },
  RuntimeFindReceiptView: { occupied: 'int' },
  RuntimeResultView: { tenant_id: 'text', space_id: 'text', run_id: 'text', origin: 'text', request_hash: 'text', result_id: 'text?', result_hash: 'text?' },
  RuntimeOwnedView: { tenant_id: 'text', space_id: 'text', resource_key: 'text', workspace_id: 'text', allocation_id: 'text', provider_receipt: 'text?', owner_kind: 'text', owner_epoch: 'int', holder_id: 'text', expires_ms: 'int', hold_until_ms: 'int', rev: 'int', pool_id: 'text?', owner_id: 'text', scope_hash: 'text', version: 'int', cleanup_request: 'text?', cleaner: 'text?', confirmed_ms: 'int?', dispatched_ms: 'int?', cleanup_since: 'int?' },
  RuntimeSweepView: { tenant_id: 'text', space_id: 'text', job_id: 'text', workspace_id: 'text', identity_epoch: 'int', membership_epoch: 'int', environment_id: 'text?', consumer_space: 'text?', created_ms: 'int', not_before_ms: 'int', job_state: 'text', owner_id: 'text', session_id: 'text', suite_id: 'text', revision: 'int', synthetic: 'int', scope_hash: 'text', writer_epoch: 'int', check_no: 'int', active_check: 'int', probe: 'int', exclude_node: 'text?', provider: 'text', engine: 'text', timeout_seconds: 'int', reserve_seconds: 'int', idle_seconds: 'int', proof_expires: 'int', version: 'int', copy_id: 'text?', thread_id: 'text?', native_offset: 'int?', digest: 'text?', size_bytes: 'int?', run_id: 'text', node_id: 'text', state: 'text', deadline_ms: 'int', instance_id: 'text', resource_key: 'text', acquired_epoch: 'int', ended_ms: 'int?', job_epoch: 'int', job_lease: 'text', job_until: 'int', job_end: 'int?', instance_epoch: 'int', instance_lease: 'text', instance_until: 'int', instance_end: 'int?', allocation_id: 'text', provider_receipt: 'text?', owner_kind: 'text', owner_epoch: 'int', holder_id: 'text', expires_ms: 'int', hold_until_ms: 'int', rev: 'int', mount_id: 'text', candidate_id: 'text', base_version: 'int', issued_writer: 'int', writer_end: 'int?', finish_kind: 'text?', cleanup_request: 'text?', cleaner: 'text?', cleanup_since: 'int?' },
  RuntimeHoldPolicyView: { authorized_until: 'int' },
  RuntimePriorIsolationView: { tenant_id: 'text', space_id: 'text', run_id: 'text', owner_id: 'text', origin_hash: 'text', purpose: 'text', environment_id: 'text', file_key: 'text', consumer_space: 'text?', expires_ms: 'int', outcome: 'text?', cleaned_ms: 'int?' },
  RuntimeExampleView: { content_id: 'text' },
  RuntimeInspectView: { tenant_id: 'text', space_id: 'text', job_id: 'text', workspace_id: 'text', identity_epoch: 'int', membership_epoch: 'int', environment_id: 'text?', consumer_space: 'text?', created_ms: 'int', not_before_ms: 'int', job_state: 'text', owner_id: 'text', session_id: 'text', suite_id: 'text', revision: 'int', synthetic: 'int', scope_hash: 'text', writer_epoch: 'int', check_no: 'int', active_check: 'int', probe: 'int', exclude_node: 'text?', provider: 'text', engine: 'text', timeout_seconds: 'int', reserve_seconds: 'int', idle_seconds: 'int', proof_expires: 'int', version: 'int', copy_id: 'text?', thread_id: 'text?', native_offset: 'int?', digest: 'text?', size_bytes: 'int?', state: 'text', run_id: 'text', result_id: 'text?' },
  RuntimeHistoryView: { job_id: 'text', result_id: 'text?' },
  RuntimeCandidateView: { tenant_id: 'text', space_id: 'text', copy_id: 'text', workspace_id: 'text', digest: 'text', size_bytes: 'int', confirmed_ms: 'int', run_id: 'text', thread_id: 'text', native_offset: 'int' },
  RuntimeProbeView: { first_job: 'text', inspector: 'text', phase: 'text' },
} as const

export class RuntimeStore {
  readonly #db: BoundStatements
  constructor(db: BoundStatements) { this.#db = db }
  runtimeTemplate(q: Readonly<{ tenantId: string, templateId: string, provider: string, engine: string }>) {
    return this.#db.writeBound('runtime.template', 'tenant text text text', [q.tenantId, q.templateId, q.provider, q.engine])
  }
  runtimeConfigure(q: Readonly<{ tenantId: string, spaceId: string, suiteId: string, revision: number, scopeHash: string, timeoutSeconds: number, reserveSeconds: number, idleSeconds: number }>) {
    return this.#db.writeBound('runtime.configure', 'tenant text text int text int int int', [q.tenantId, q.spaceId, q.suiteId, q.revision, q.scopeHash, q.timeoutSeconds, q.reserveSeconds, q.idleSeconds])
  }
  runtimeProof(q: Readonly<{ tenantId: string, spaceId: string, suiteId: string, revision: number, evidence: string, proofHash: string, expiresMs: number, checkNo: number }>) {
    return this.#db.writeBound('runtime.proof', 'tenant text text int text text int int', [q.tenantId, q.spaceId, q.suiteId, q.revision, q.evidence, q.proofHash, q.expiresMs, q.checkNo])
  }
  runtimeDecide(q: Readonly<{ tenantId: string, spaceId: string, suiteId: string, revision: number, sequence: number, action: string, actorId: string, atMs: number, checkNo: number }>) {
    return this.#db.writeBound('runtime.decide', 'tenant text text int int text text int int', [q.tenantId, q.spaceId, q.suiteId, q.revision, q.sequence, q.action, q.actorId, q.atMs, q.checkNo])
  }
  runtimeAllow(q: Readonly<{ tenantId: string, spaceId: string, suiteId: string, revision: number, sequence: number }>) {
    return this.#db.writeBound('runtime.allow', 'tenant text text int int', [q.tenantId, q.spaceId, q.suiteId, q.revision, q.sequence])
  }
  runtimeDisallow(q: Readonly<{ tenantId: string, spaceId: string, suiteId: string, revision: number }>) {
    return this.#db.writeBound('runtime.disallow', 'tenant text text int', [q.tenantId, q.spaceId, q.suiteId, q.revision])
  }
  runtimeLatest(q: Readonly<{ tenantId: string, spaceId: string, suiteId: string }>) {
    return this.#db.readBound('runtime.latest', 'tenant text text', [q.tenantId, q.spaceId, q.suiteId], views.RuntimeLatestView)
  }
  runtimeSuite(q: Readonly<{ tenantId: string, spaceId: string, suiteId: string, revision: number }>) {
    return this.#db.readBound('runtime.suite', 'tenant text text int', [q.tenantId, q.spaceId, q.suiteId, q.revision], views.RuntimeLatestView)
  }
  runtimeBind(q: Readonly<{ tenantId: string, spaceId: string, environmentId: string, suiteId: string, revision: number, releaseSequence: number }>) {
    return this.#db.writeBound('runtime.bind', 'tenant text text text int int', [q.tenantId, q.spaceId, q.environmentId, q.suiteId, q.revision, q.releaseSequence])
  }
  runtimeGrant(q: Readonly<{ tenantId: string, spaceId: string, environmentId: string, authorId: string, grantedMs: number }>) {
    return this.#db.writeBound('runtime.grant', 'tenant text text text int', [q.tenantId, q.spaceId, q.environmentId, q.authorId, q.grantedMs])
  }
  runtimeDefault(q: Readonly<{ tenantId: string, spaceId: string, environmentId: string }>) {
    return this.#db.writeBound('runtime.default', 'tenant text text', [q.tenantId, q.spaceId, q.environmentId])
  }
  runtimeBindings(q: Readonly<{ tenantId: string, spaceId: string, expiresMs: number | null }>) {
    return this.#db.listBound('runtime.bindings', 'tenant text int?', [q.tenantId, q.spaceId, q.expiresMs], views.RuntimeBindingsView)
  }
  runtimeEnvironment(q: Readonly<{ tenantId: string, spaceId: string, environmentId: string }>) {
    return this.#db.readBound('runtime.environment', 'tenant text text', [q.tenantId, q.spaceId, q.environmentId], views.RuntimeLatestView)
  }
  runtimeWorkspace(q: Readonly<{ tenantId: string, spaceId: string, ownerId: string, sessionId: string, synthetic: number }>) {
    return this.#db.readBound('runtime.workspace', 'tenant text text text int', [q.tenantId, q.spaceId, q.ownerId, q.sessionId, q.synthetic], views.RuntimeWorkspaceView)
  }
  runtimeNewWorkspace(q: Readonly<{ tenantId: string, spaceId: string, workspaceId: string, ownerId: string, sessionId: string, suiteId: string, revision: number, synthetic: number, scopeHash: string, checkNo: number }>) {
    return this.#db.writeBound('runtime.newWorkspace', 'tenant text text text text text int int text int', [q.tenantId, q.spaceId, q.workspaceId, q.ownerId, q.sessionId, q.suiteId, q.revision, q.synthetic, q.scopeHash, q.checkNo])
  }
  runtimeJob(q: Readonly<{ tenantId: string, spaceId: string, jobId: string }>) {
    return this.#db.readBound('runtime.job', 'tenant text text', [q.tenantId, q.spaceId, q.jobId], views.RuntimeJobView)
  }
  runtimeEnqueue(q: Readonly<{ tenantId: string, spaceId: string, jobId: string, workspaceId: string, identityEpoch: number, membershipEpoch: number, environmentId: string | null, consumerSpace: string | null, createdMs: number, notBeforeMs: number }>) {
    return this.#db.writeBound('runtime.enqueue', 'tenant text text text int int text? text? int int', [q.tenantId, q.spaceId, q.jobId, q.workspaceId, q.identityEpoch, q.membershipEpoch, q.environmentId, q.consumerSpace, q.createdMs, q.notBeforeMs])
  }
  runtimeResources(q: Readonly<{ tenantId: string, spaceId: string }>) {
    return this.#db.listBound('runtime.resources', 'tenant text', [q.tenantId, q.spaceId], views.RuntimeResourcesView)
  }
  runtimeDisks(q: Readonly<{ tenantId: string, spaceId: string }>) {
    return this.#db.listBound('runtime.disks', 'tenant text', [q.tenantId, q.spaceId], views.RuntimeDisksView)
  }
  runtimeSelect(q: Readonly<{ tenantId: string, spaceId: string, notBeforeMs: number | null, jobId: string | null, provider: string | null, excludeNode: string }>) {
    return this.#db.listBound('runtime.select', 'tenant text int? text? text? text? text? text', [q.tenantId, q.spaceId, q.notBeforeMs, q.jobId, q.jobId, q.provider, q.provider, q.excludeNode], views.RuntimeSelectView)
  }
  runtimeNode(q: Readonly<{ tenantId: string, spaceId: string, nodeId: string, seenMs: number }>) {
    return this.#db.writeBound('runtime.node', 'tenant text text int', [q.tenantId, q.spaceId, q.nodeId, q.seenMs])
  }
  runtimeResource(q: Readonly<{ tenantId: string, spaceId: string, workspaceId: string }>) {
    return this.#db.readBound('runtime.resource', 'tenant text text', [q.tenantId, q.spaceId, q.workspaceId], views.RuntimeResourceView)
  }
  runtimeOccupied(q: Readonly<{ tenantId: string }>) {
    return this.#db.readBound('runtime.occupied', 'tenant', [q.tenantId], views.RuntimeOccupiedView)
  }
  runtimeAllocate(q: Readonly<{ tenantId: string, spaceId: string, resourceKey: string, workspaceId: string, allocationId: string, holderId: string, expiresMs: number }>) {
    return this.#db.writeBound('runtime.allocate', 'tenant text text text text text int', [q.tenantId, q.spaceId, q.resourceKey, q.workspaceId, q.allocationId, q.holderId, q.expiresMs])
  }
  runtimeCapacity(q: Readonly<{ tenantId: string, spaceId: string, resourceKey: string, heldMs: number }>) {
    return this.#db.writeBound('runtime.capacity', 'tenant text text int', [q.tenantId, q.spaceId, q.resourceKey, q.heldMs])
  }
  runtimeClaim(q: Readonly<{ tenantId: string, spaceId: string, jobId: string, notBeforeMs: number }>) {
    return this.#db.writeBound('runtime.claim', 'tenant text text int', [q.tenantId, q.spaceId, q.jobId, q.notBeforeMs])
  }
  runtimeRun(q: Readonly<{ tenantId: string, spaceId: string, runId: string, jobId: string, nodeId: string, state: string, startedMs: number, deadlineMs: number }>) {
    return this.#db.writeBound('runtime.run', 'tenant text text text text text int int', [q.tenantId, q.spaceId, q.runId, q.jobId, q.nodeId, q.state, q.startedMs, q.deadlineMs])
  }
  runtimeLease(q: Readonly<{ tenantId: string, spaceId: string, runId: string, leaseId: string, holder: string, expiresMs: number }>) {
    return this.#db.writeBound('runtime.lease', 'tenant text text text text int', [q.tenantId, q.spaceId, q.runId, q.leaseId, q.holder, q.expiresMs])
  }
  runtimeInstance(q: Readonly<{ tenantId: string, spaceId: string, instanceId: string, runId: string, resourceKey: string, acquiredEpoch: number }>) {
    return this.#db.writeBound('runtime.instance', 'tenant text text text text int', [q.tenantId, q.spaceId, q.instanceId, q.runId, q.resourceKey, q.acquiredEpoch])
  }
  runtimeInstanceLease(q: Readonly<{ tenantId: string, spaceId: string, instanceId: string, leaseId: string, holder: string, expiresMs: number }>) {
    return this.#db.writeBound('runtime.instanceLease', 'tenant text text text text int', [q.tenantId, q.spaceId, q.instanceId, q.leaseId, q.holder, q.expiresMs])
  }
  runtimeMountPlan(q: Readonly<{ tenantId: string, spaceId: string, runId: string, mountId: string, candidateId: string, baseVersion: number }>) {
    return this.#db.writeBound('runtime.mountPlan', 'tenant text text text text int', [q.tenantId, q.spaceId, q.runId, q.mountId, q.candidateId, q.baseVersion])
  }
  runtimeNextWriter(q: Readonly<{ tenantId: string, spaceId: string, workspaceId: string, writerEpoch: number }>) {
    return this.#db.writeBound('runtime.nextWriter', 'tenant text text int', [q.tenantId, q.spaceId, q.workspaceId, q.writerEpoch])
  }
  runtimeWriter(q: Readonly<{ tenantId: string, spaceId: string, workspaceId: string, writerEpoch: number, runId: string }>) {
    return this.#db.writeBound('runtime.writer', 'tenant text text int text', [q.tenantId, q.spaceId, q.workspaceId, q.writerEpoch, q.runId])
  }
  runtimeActive(q: Readonly<{ tenantId: string, spaceId: string, runId: string }>) {
    return this.#db.readBound('runtime.active', 'tenant text text', [q.tenantId, q.spaceId, q.runId], views.RuntimeActiveView)
  }
  runtimeState(q: Readonly<{ state: string, tenantId: string, spaceId: string, runId: string, previousState: string }>) {
    return this.#db.writeBound('runtime.state', 'text tenant text text text', [q.state, q.tenantId, q.spaceId, q.runId, q.previousState])
  }
  runtimeRenewJob(q: Readonly<{ expiresMs: number, tenantId: string, spaceId: string, runId: string, leaseId: string, jobEpoch: number, holder: string, previousExpiresMs: number }>) {
    return this.#db.writeBound('runtime.renewJob', 'int tenant text text text int text int', [q.expiresMs, q.tenantId, q.spaceId, q.runId, q.leaseId, q.jobEpoch, q.holder, q.previousExpiresMs])
  }
  runtimeRenewInstance(q: Readonly<{ expiresMs: number, tenantId: string, spaceId: string, instanceId: string, leaseId: string, instanceEpoch: number, holder: string, previousExpiresMs: number }>) {
    return this.#db.writeBound('runtime.renewInstance', 'int tenant text text text int text int', [q.expiresMs, q.tenantId, q.spaceId, q.instanceId, q.leaseId, q.instanceEpoch, q.holder, q.previousExpiresMs])
  }
  runtimeObserve(q: Readonly<{ tenantId: string, spaceId: string, resourceKey: string, ownerEpoch: number, requestId: string, kind: string, proofHash: string, observedMs: number }>) {
    return this.#db.writeBound('runtime.observe', 'tenant text text int text text text int', [q.tenantId, q.spaceId, q.resourceKey, q.ownerEpoch, q.requestId, q.kind, q.proofHash, q.observedMs])
  }
  runtimeFindReceipt(q: Readonly<{ providerReceipt: string }>) {
    return this.#db.readBound('runtime.findReceipt', 'text', [q.providerReceipt], views.RuntimeFindReceiptView)
  }
  runtimeRecord(q: Readonly<{ ownerKind: string, providerReceipt: string | null, tenantId: string, spaceId: string, resourceKey: string, ownerEpoch: number, holderId: string, rev: number }>) {
    return this.#db.writeBound('runtime.record', 'text text? tenant text text int text int', [q.ownerKind, q.providerReceipt, q.tenantId, q.spaceId, q.resourceKey, q.ownerEpoch, q.holderId, q.rev])
  }
  runtimeFinish(q: Readonly<{ tenantId: string, spaceId: string, runId: string, kind: string, createdMs: number }>) {
    return this.#db.writeBound('runtime.finish', 'tenant text text text int', [q.tenantId, q.spaceId, q.runId, q.kind, q.createdMs])
  }
  runtimeRetire(q: Readonly<{ tenantId: string, spaceId: string, resourceKey: string, ownerEpoch: number, rev: number }>) {
    return this.#db.writeBound('runtime.retire', 'tenant text text int int', [q.tenantId, q.spaceId, q.resourceKey, q.ownerEpoch, q.rev])
  }
  runtimeReleaseIntent(q: Readonly<{ tenantId: string, spaceId: string, resourceKey: string, ownerEpoch: number, requestId: string, holder: string, createdMs: number }>) {
    return this.#db.writeBound('runtime.releaseIntent', 'tenant text text int text text int', [q.tenantId, q.spaceId, q.resourceKey, q.ownerEpoch, q.requestId, q.holder, q.createdMs])
  }
  runtimeDispatchCleanup(q: Readonly<{ dispatchedMs: number | null, tenantId: string, spaceId: string, resourceKey: string, ownerEpoch: number, holder: string, requestId: string }>) {
    return this.#db.writeBound('runtime.dispatchCleanup', 'int? tenant text text int text text', [q.dispatchedMs, q.tenantId, q.spaceId, q.resourceKey, q.ownerEpoch, q.holder, q.requestId])
  }
  runtimeReleaseReceipt(q: Readonly<{ confirmedMs: number | null, tenantId: string, spaceId: string, resourceKey: string, ownerEpoch: number, holder: string }>) {
    return this.#db.writeBound('runtime.releaseReceipt', 'int? tenant text text int text', [q.confirmedMs, q.tenantId, q.spaceId, q.resourceKey, q.ownerEpoch, q.holder])
  }
  runtimeRelease(q: Readonly<{ tenantId: string, spaceId: string, resourceKey: string, ownerEpoch: number, rev: number }>) {
    return this.#db.writeBound('runtime.release', 'tenant text text int int', [q.tenantId, q.spaceId, q.resourceKey, q.ownerEpoch, q.rev])
  }
  runtimeUnallocated(q: Readonly<{ tenantId: string, spaceId: string, resourceKey: string, ownerEpoch: number, rev: number }>) {
    return this.#db.writeBound('runtime.unallocated', 'tenant text text int int', [q.tenantId, q.spaceId, q.resourceKey, q.ownerEpoch, q.rev])
  }
  runtimeFree(q: Readonly<{ releasedMs: number | null, tenantId: string, spaceId: string, resourceKey: string }>) {
    return this.#db.writeBound('runtime.free', 'int? tenant text text', [q.releasedMs, q.tenantId, q.spaceId, q.resourceKey])
  }
  runtimeStopWriter(q: Readonly<{ endedMs: number | null, tenantId: string, spaceId: string, runId: string, writerEpoch: number }>) {
    return this.#db.writeBound('runtime.stopWriter', 'int? tenant text text int', [q.endedMs, q.tenantId, q.spaceId, q.runId, q.writerEpoch])
  }
  runtimeStopInstance(q: Readonly<{ endedMs: number | null, outcome: string | null, tenantId: string, spaceId: string, instanceId: string, acquiredEpoch: number }>) {
    return this.#db.writeBound('runtime.stopInstance', 'int? text? tenant text text int', [q.endedMs, q.outcome, q.tenantId, q.spaceId, q.instanceId, q.acquiredEpoch])
  }
  runtimeStopInstanceLease(q: Readonly<{ endedMs: number | null, tenantId: string, spaceId: string, instanceId: string, leaseId: string }>) {
    return this.#db.writeBound('runtime.stopInstanceLease', 'int? tenant text text text', [q.endedMs, q.tenantId, q.spaceId, q.instanceId, q.leaseId])
  }
  runtimeStopJobLease(q: Readonly<{ endedMs: number | null, tenantId: string, spaceId: string, runId: string, leaseId: string }>) {
    return this.#db.writeBound('runtime.stopJobLease', 'int? tenant text text text', [q.endedMs, q.tenantId, q.spaceId, q.runId, q.leaseId])
  }
  runtimeEnd(q: Readonly<{ state: string, tenantId: string, spaceId: string, jobId: string }>) {
    return this.#db.writeBound('runtime.end', 'text tenant text text', [q.state, q.tenantId, q.spaceId, q.jobId])
  }
  runtimeMount(q: Readonly<{ proof: string | null, tenantId: string, spaceId: string, runId: string, mountId: string }>) {
    return this.#db.writeBound('runtime.mount', 'text? tenant text text text', [q.proof, q.tenantId, q.spaceId, q.runId, q.mountId])
  }
  runtimeRestore(q: Readonly<{ tenantId: string, spaceId: string, runId: string, scopeHash: string, proofHash: string }>) {
    return this.#db.writeBound('runtime.restore', 'tenant text text text text', [q.tenantId, q.spaceId, q.runId, q.scopeHash, q.proofHash])
  }
  runtimeTurn(q: Readonly<{ tenantId: string, spaceId: string, runId: string, origin: string, requestHash: string }>) {
    return this.#db.writeBound('runtime.turn', 'tenant text text text text', [q.tenantId, q.spaceId, q.runId, q.origin, q.requestHash])
  }
  runtimeAnswer(q: Readonly<{ resultId: string | null, resultHash: string | null, tenantId: string, spaceId: string, runId: string, requestHash: string }>) {
    return this.#db.writeBound('runtime.answer', 'text? text? tenant text text text', [q.resultId, q.resultHash, q.tenantId, q.spaceId, q.runId, q.requestHash])
  }
  runtimeResult(q: Readonly<{ tenantId: string, spaceId: string, runId: string }>) {
    return this.#db.readBound('runtime.result', 'tenant text text', [q.tenantId, q.spaceId, q.runId], views.RuntimeResultView)
  }
  runtimeCopy(q: Readonly<{ tenantId: string, spaceId: string, copyId: string, workspaceId: string, digest: string, sizeBytes: number, confirmedMs: number, runId: string, threadId: string, nativeOffset: number }>) {
    return this.#db.writeBound('runtime.copy', 'tenant text text text text int int text text int', [q.tenantId, q.spaceId, q.copyId, q.workspaceId, q.digest, q.sizeBytes, q.confirmedMs, q.runId, q.threadId, q.nativeOffset])
  }
  runtimeCheckpoint(q: Readonly<{ tenantId: string, spaceId: string, workspaceId: string, version: number, runId: string, copyId: string, threadId: string, nativeOffset: number }>) {
    return this.#db.writeBound('runtime.checkpoint', 'tenant text text int text text text int', [q.tenantId, q.spaceId, q.workspaceId, q.version, q.runId, q.copyId, q.threadId, q.nativeOffset])
  }
  runtimePublish(q: Readonly<{ tenantId: string, spaceId: string, workspaceId: string, version: number }>) {
    return this.#db.writeBound('runtime.publish', 'tenant text text int', [q.tenantId, q.spaceId, q.workspaceId, q.version])
  }
  runtimeHandback(q: Readonly<{ holdUntilMs: number, tenantId: string, spaceId: string, resourceKey: string, ownerEpoch: number, holderId: string, rev: number }>) {
    return this.#db.writeBound('runtime.handback', 'int tenant text text int text int', [q.holdUntilMs, q.tenantId, q.spaceId, q.resourceKey, q.ownerEpoch, q.holderId, q.rev])
  }
  runtimeReuse(q: Readonly<{ holderId: string, tenantId: string, spaceId: string, resourceKey: string, ownerEpoch: number, rev: number, holdUntilMs: number, expiresMs: number }>) {
    return this.#db.writeBound('runtime.reuse', 'text tenant text text int int int int', [q.holderId, q.tenantId, q.spaceId, q.resourceKey, q.ownerEpoch, q.rev, q.holdUntilMs, q.expiresMs])
  }
  runtimeOwned(q: Readonly<{ tenantId: string, spaceId: string, resourceKey: string }>) {
    return this.#db.readBound('runtime.owned', 'tenant text text', [q.tenantId, q.spaceId, q.resourceKey], views.RuntimeOwnedView)
  }
  runtimeExpired(q: Readonly<{ tenantId: string, spaceId: string, resourceKey: string }>) {
    return this.#db.readBound('runtime.expired', 'tenant text text', [q.tenantId, q.spaceId, q.resourceKey], views.RuntimeActiveView)
  }
  runtimeSweep(q: Readonly<{ tenantId: string, spaceId: string, provider: string | null, nowMs: number }>) {
    return this.#db.listBound('runtime.sweep', 'tenant text text? int', [q.tenantId, q.spaceId, q.provider, q.nowMs], views.RuntimeSweepView)
  }
  runtimeHoldPolicy(q: Readonly<{ tenantId: string, spaceId: string, originKey: string }>) {
    return this.#db.readBound('runtime.holdPolicy', 'tenant text text', [q.tenantId, q.spaceId, q.originKey], views.RuntimeHoldPolicyView)
  }
  runtimeIsolate(q: Readonly<{ tenantId: string, spaceId: string, runId: string, ownerId: string, originHash: string, purpose: string, environmentId: string, fileKey: string, consumerSpace: string | null, expiresMs: number }>) {
    return this.#db.writeBound('runtime.isolate', 'tenant text text text text text text text text? int', [q.tenantId, q.spaceId, q.runId, q.ownerId, q.originHash, q.purpose, q.environmentId, q.fileKey, q.consumerSpace, q.expiresMs])
  }
  runtimePriorIsolation(q: Readonly<{ tenantId: string, spaceId: string, ownerId: string, originHash: string }>) {
    return this.#db.readBound('runtime.priorIsolation', 'tenant text text text', [q.tenantId, q.spaceId, q.ownerId, q.originHash], views.RuntimePriorIsolationView)
  }
  runtimeIsolation(q: Readonly<{ tenantId: string, spaceId: string, runId: string }>) {
    return this.#db.readBound('runtime.isolation', 'tenant text text', [q.tenantId, q.spaceId, q.runId], views.RuntimePriorIsolationView)
  }
  runtimeByOwner(q: Readonly<{ tenantId: string, ownerId: string, runId: string }>) {
    return this.#db.readBound('runtime.byOwner', 'tenant text text', [q.tenantId, q.ownerId, q.runId], views.RuntimePriorIsolationView)
  }
  runtimeOutstanding(q: Readonly<{ tenantId: string }>) {
    return this.#db.listBound('runtime.outstanding', 'tenant', [q.tenantId], views.RuntimePriorIsolationView)
  }
  runtimeCleaned(q: Readonly<{ outcome: string | null, cleanedMs: number | null, tenantId: string, spaceId: string, runId: string }>) {
    return this.#db.writeBound('runtime.cleaned', 'text? int? tenant text text', [q.outcome, q.cleanedMs, q.tenantId, q.spaceId, q.runId])
  }
  runtimeSample(q: Readonly<{ tenantId: string, spaceId: string, jobId: string, contentId: string }>) {
    return this.#db.writeBound('runtime.sample', 'tenant text text text', [q.tenantId, q.spaceId, q.jobId, q.contentId])
  }
  runtimeExample(q: Readonly<{ tenantId: string, spaceId: string, jobId: string }>) {
    return this.#db.readBound('runtime.example', 'tenant text text', [q.tenantId, q.spaceId, q.jobId], views.RuntimeExampleView)
  }
  runtimeInspect(q: Readonly<{ tenantId: string, spaceId: string, ownerId: string | null, jobId: string | null }>) {
    return this.#db.readBound('runtime.inspect', 'tenant text text? text?', [q.tenantId, q.spaceId, q.ownerId, q.jobId], views.RuntimeInspectView)
  }
  runtimeHistory(q: Readonly<{ tenantId: string, spaceId: string, workspaceId: string, version: number }>) {
    return this.#db.listBound('runtime.history', 'tenant text text int', [q.tenantId, q.spaceId, q.workspaceId, q.version], views.RuntimeHistoryView)
  }
  runtimeConnectIntent(q: Readonly<{ tenantId: string, spaceId: string, runId: string, requestId: string, oldExpiry: number }>) {
    return this.#db.writeBound('runtime.connectIntent', 'tenant text text text int', [q.tenantId, q.spaceId, q.runId, q.requestId, q.oldExpiry])
  }
  runtimeConnected(q: Readonly<{ newExpiry: number | null, connectedMs: number | null, tenantId: string, spaceId: string, runId: string, oldExpiry: number }>) {
    return this.#db.writeBound('runtime.connected', 'int? int? tenant text text int', [q.newExpiry, q.connectedMs, q.tenantId, q.spaceId, q.runId, q.oldExpiry])
  }
  runtimeWindow(q: Readonly<{ expiresMs: number, tenantId: string, spaceId: string, resourceKey: string, ownerEpoch: number, holderId: string, rev: number, previousExpiresMs: number }>) {
    return this.#db.writeBound('runtime.window', 'int tenant text text int text int int', [q.expiresMs, q.tenantId, q.spaceId, q.resourceKey, q.ownerEpoch, q.holderId, q.rev, q.previousExpiresMs])
  }
  runtimeCancel(q: Readonly<{ tenantId: string, spaceId: string, runId: string }>) {
    return this.#db.writeBound('runtime.cancel', 'tenant text text', [q.tenantId, q.spaceId, q.runId])
  }
  runtimeCandidate(q: Readonly<{ tenantId: string, spaceId: string, copyId: string, runId: string }>) {
    return this.#db.readBound('runtime.candidate', 'tenant text text text', [q.tenantId, q.spaceId, q.copyId, q.runId], views.RuntimeCandidateView)
  }
  runtimeCancelJob(q: Readonly<{ tenantId: string, jobId: string }>) {
    return this.#db.writeBound('runtime.cancelJob', 'tenant text', [q.tenantId, q.jobId])
  }
  runtimeRecoverJob(q: Readonly<{ leaseId: string, holder: string, expiresMs: number, tenantId: string, spaceId: string, runId: string, previousLeaseId: string, jobEpoch: number }>) {
    return this.#db.writeBound('runtime.recoverJob', 'text text int tenant text text text int', [q.leaseId, q.holder, q.expiresMs, q.tenantId, q.spaceId, q.runId, q.previousLeaseId, q.jobEpoch])
  }
  runtimeRecoverInstance(q: Readonly<{ leaseId: string, holder: string, expiresMs: number, tenantId: string, spaceId: string, instanceId: string, previousLeaseId: string, instanceEpoch: number }>) {
    return this.#db.writeBound('runtime.recoverInstance', 'text text int tenant text text text int', [q.leaseId, q.holder, q.expiresMs, q.tenantId, q.spaceId, q.instanceId, q.previousLeaseId, q.instanceEpoch])
  }
  runtimeRecover(q: Readonly<{ nodeId: string, state: string, tenantId: string, spaceId: string, runId: string, previousNodeId: string, previousState: string }>) {
    return this.#db.writeBound('runtime.recover', 'text text tenant text text text text', [q.nodeId, q.state, q.tenantId, q.spaceId, q.runId, q.previousNodeId, q.previousState])
  }
  runtimeAssumeCleanup(q: Readonly<{ holder: string, tenantId: string, spaceId: string, resourceKey: string, ownerEpoch: number }>) {
    return this.#db.writeBound('runtime.assumeCleanup', 'text tenant text text int', [q.holder, q.tenantId, q.spaceId, q.resourceKey, q.ownerEpoch])
  }
  runtimeHandoff(q: Readonly<{ tenantId: string, spaceId: string, resourceKey: string, ownerEpoch: number, rev: number }>) {
    return this.#db.writeBound('runtime.handoff', 'tenant text text int int', [q.tenantId, q.spaceId, q.resourceKey, q.ownerEpoch, q.rev])
  }
  runtimeStartProbe(q: Readonly<{ tenantId: string, spaceId: string, suiteId: string, revision: number, checkNo: number, sequence: number, inspector: string, firstJob: string }>) {
    return this.#db.writeBound('runtime.startProbe', 'tenant text text int int int text text', [q.tenantId, q.spaceId, q.suiteId, q.revision, q.checkNo, q.sequence, q.inspector, q.firstJob])
  }
  runtimeContinueProbe(q: Readonly<{ secondJob: string | null, tenantId: string, spaceId: string, suiteId: string, revision: number, checkNo: number, sequence: number, inspector: string }>) {
    return this.#db.writeBound('runtime.continueProbe', 'text? tenant text text int int int text', [q.secondJob, q.tenantId, q.spaceId, q.suiteId, q.revision, q.checkNo, q.sequence, q.inspector])
  }
  runtimeProbe(q: Readonly<{ tenantId: string, spaceId: string, suiteId: string, revision: number, checkNo: number, sequence: number }>) {
    return this.#db.readBound('runtime.probe', 'tenant text text int int int', [q.tenantId, q.spaceId, q.suiteId, q.revision, q.checkNo, q.sequence], views.RuntimeProbeView)
  }
}
