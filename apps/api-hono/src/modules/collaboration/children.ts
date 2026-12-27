import type { Views } from '../core/public.ts'
import {
  requiredColumn,
  Database,
  Failure,
  changed,
  conflict,
  found,
  hash,
  id,
  space,
  type Db03Actor,
} from '../core/public.ts'
import type { Db03Access } from '../access/public.ts'
import type { Db03Runtime } from '../runtime/public.ts'
import type { Selection } from '../release/public.ts'

// 子执行独占实例，任务租约留在根执行上。
export class ChildRuns {
  private readonly db: Database
  private readonly access: Db03Access
  private readonly runtime: Db03Runtime
  constructor(db: Database, access: Db03Access, runtime: Db03Runtime) {
    this.db = db
    this.access = access
    this.runtime = runtime
  }

  root(tenant: string, execution: string) {
    const root = this.db.collaboration.collabRoot({ tenantId: tenant, jobId: execution, nowMs: Date.now() })
    if (!root) throw new Failure(409, 'EXECUTION_EXPIRED')
    return root
  }

  start(
    a: Db03Actor,
    child: Selection,
    root: Views['CollabRootView'],
    job: string,
    parent: string,
    step: string,
    digest: string,
    paused?: string,
  ) {
    const { db, runtime, access } = this
    const t = a.tenant,
      s = space(child.executor),
      device = root.node_id
    const delegation = paused ?? Database.id(),
      key = Database.id(),
      instance = Database.id(),
      now = Date.now()
    let deadline = Math.min(
      root.job_until,
      root.instance_until,
      root.deadline_ms - 1000 * root.reserve_seconds,
    )
    if (deadline <= now) throw conflict()
    if (paused)
      changed(
        db.collaboration.collabConsume({
          resumedMs: now,
          tenantId: t,
          delegationId: delegation,
          expiresMs: now,
        }),
      )
    const run = runtime.isolateDelegate(a, child, paused ? Database.id() : delegation, job)
    const proof = found(db.runtime.runtimeIsolation({ tenantId: t, spaceId: s, runId: run }))
    deadline = Math.min(deadline, proof.expires_ms)
    runtime.enqueue(a, child, run, delegation)
    const workspace = found(db.runtime.runtimeJob({ tenantId: t, spaceId: s, jobId: run })).workspace_id
    access.member({ tenant: t, actor: device, space: s, sessionId: '', identityEpoch: 0, node: true }, s)
    changed(db.runtime.runtimeNode({ tenantId: t, spaceId: s, nodeId: device, seenMs: now }))
    changed(db.runtime.runtimeClaim({ tenantId: t, spaceId: s, jobId: run, notBeforeMs: Date.now() }))
    changed(
      db.runtime.runtimeAllocate({
        tenantId: t,
        spaceId: s,
        resourceKey: key,
        workspaceId: workspace,
        allocationId: Database.id(),
        holderId: instance,
        expiresMs: deadline,
      }),
    )
    changed(db.runtime.runtimeCapacity({ tenantId: t, spaceId: s, resourceKey: key, heldMs: now }))
    changed(
      db.runtime.runtimeRun({
        tenantId: t,
        spaceId: s,
        runId: run,
        jobId: run,
        nodeId: device,
        state: 'active',
        startedMs: now,
        deadlineMs: deadline,
      }),
    )
    changed(
      db.runtime.runtimeInstance({
        tenantId: t,
        spaceId: s,
        instanceId: instance,
        runId: run,
        resourceKey: key,
        acquiredEpoch: 1,
      }),
    )
    changed(
      db.runtime.runtimeInstanceLease({
        tenantId: t,
        spaceId: s,
        instanceId: instance,
        leaseId: Database.id(),
        holder: device,
        expiresMs: deadline,
      }),
    )
    const evidence = hash('local', proof.file_key, run)
    changed(
      db.runtime.runtimeRecord({
        ownerKind: 'active',
        providerReceipt: evidence,
        tenantId: t,
        spaceId: s,
        resourceKey: key,
        ownerEpoch: 1,
        holderId: instance,
        rev: 1,
      }),
    )
    changed(
      db.runtime.runtimeObserve({
        tenantId: t,
        spaceId: s,
        resourceKey: key,
        ownerEpoch: 1,
        requestId: Database.id(),
        kind: 'created',
        proofHash: evidence,
        observedMs: now,
      }),
    )
    if (paused)
      changed(
        db.collaboration.collabResume({
          rootRun: root.run_id,
          parentRun: parent,
          childRun: run,
          deadlineMs: deadline,
          tenantId: t,
          delegationId: delegation,
          childSpace: s,
        }),
      )
    else
      changed(
        db.collaboration.collabStart({
          tenantId: t,
          delegationId: delegation,
          jobId: job,
          stepId: step,
          ordinal: 1,
          parentRun: parent,
          rootRun: root.run_id,
          kind: 'internal',
          actor: a.actor,
          target: child.agent,
          version: child.version,
          basisId: child.id,
          requestHash: digest,
          messageId: Database.id(),
          childRun: run,
          childSpace: s,
          state: 'running',
          createdMs: now,
          deadlineMs: deadline,
        }),
      )
    return { id: delegation, run }
  }

  live(t: string, delegation: string) {
    const row = found(this.db.collaboration.collabChild({ tenantId: t, delegationId: delegation }))
    if (row.deadline_ms <= Date.now() || row.outcome != null) throw new Failure(409, 'EXECUTION_EXPIRED')
    return row
  }

  pause(t: string, delegation: string, reason: string, expires: number) {
    const now = Date.now()
    if (now >= expires) throw Failure.forbidden()
    changed(
      this.db.collaboration.collabPause({
        stepId: reason,
        savedMs: now,
        expiresMs: expires,
        tenantId: t,
        delegationId: delegation,
      }),
    )
    this.finish(t, delegation, null, true)
  }
  finish(t: string, delegation: string, verdict: string | null, waiting = false) {
    const { db, runtime, access } = this
    const success = waiting || verdict != null
    const row = success
      ? this.live(t, delegation)
      : db.collaboration.collabChild({ tenantId: t, delegationId: delegation })
    if (!row) return
    const run = requiredColumn(row.child_run),
      s = requiredColumn(row.child_space),
      key = row.resource_key
    const request = Database.id(),
      actor = row.actor,
      state = success ? 'done' : 'aborted'
    const owner = {
      tenant: t,
      actor,
      space: row.consumer_space,
      sessionId: '',
      identityEpoch: 0,
      node: false,
    }
    const now = Date.now(),
      epoch = row.owner_epoch,
      rev = row.rev
    changed(db.runtime.runtimeFinish({ tenantId: t, spaceId: s, runId: run, kind: state, createdMs: now }))
    changed(db.runtime.runtimeRetire({ tenantId: t, spaceId: s, resourceKey: key, ownerEpoch: epoch, rev }))
    changed(
      db.runtime.runtimeReleaseIntent({
        tenantId: t,
        spaceId: s,
        resourceKey: key,
        ownerEpoch: epoch,
        requestId: request,
        holder: actor,
        createdMs: now,
      }),
    )
    runtime.releaseIsolated(owner, run, success)
    changed(
      db.runtime.runtimeObserve({
        tenantId: t,
        spaceId: s,
        resourceKey: key,
        ownerEpoch: epoch,
        requestId: request,
        kind: 'released',
        proofHash: hash(run, request),
        observedMs: now,
      }),
    )
    changed(
      db.runtime.runtimeReleaseReceipt({
        confirmedMs: now,
        tenantId: t,
        spaceId: s,
        resourceKey: key,
        ownerEpoch: epoch,
        holder: actor,
      }),
    )
    changed(
      db.runtime.runtimeRelease({
        tenantId: t,
        spaceId: s,
        resourceKey: key,
        ownerEpoch: epoch,
        rev: rev + 1,
      }),
    )
    changed(db.runtime.runtimeFree({ releasedMs: now, tenantId: t, spaceId: s, resourceKey: key }))
    changed(
      db.runtime.runtimeStopInstanceLease({
        endedMs: now,
        tenantId: t,
        spaceId: s,
        instanceId: row.instance_id,
        leaseId: row.lease_id,
      }),
    )
    changed(
      db.runtime.runtimeStopInstance({
        endedMs: now,
        outcome: state,
        tenantId: t,
        spaceId: s,
        instanceId: row.instance_id,
        acquiredEpoch: epoch,
      }),
    )
    changed(
      db.runtime.runtimeState({
        state: 'released',
        tenantId: t,
        spaceId: s,
        runId: run,
        previousState: 'active',
      }),
    )
    changed(db.runtime.runtimeEnd({ state, tenantId: t, spaceId: s, jobId: run }))
    changed(
      db.collaboration.collabChange({
        state: waiting ? 'waiting' : state,
        tenantId: t,
        delegationId: delegation,
        previousState: 'running',
      }),
    )
    if (waiting) return
    const proof = success ? access.putContent(owner, 'verdict', { result: verdict }) : null
    changed(
      db.collaboration.collabReceipt({
        tenantId: t,
        delegationId: delegation,
        revision: 1,
        state,
        resultId: proof,
        remoteTask: null,
        contextId: null,
        receivedMs: now,
      }),
    )
  }

  tick() {
    for (const tenant of this.db.config.tenants) {
      const t = id(tenant, 'tenant')
      this.db.transaction(() => {
        for (const row of this.db.collaboration.collabStale({ tenantId: t, deadlineMs: Date.now() }))
          this.finish(t, row.delegation_id, null)
      })
    }
  }
}
