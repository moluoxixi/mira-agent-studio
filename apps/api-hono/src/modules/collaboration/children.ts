import type { Access } from '../access/public.ts'
import type { Views } from '../core/public.ts'
import { Database, Failure, changed, conflict, found, id, space, type Actor } from '../core/public.ts'
import type { Selection } from '../release/public.ts'
import type { RuntimeControl } from '../runtime/public.ts'
import { CollaborationStore } from './store.generated.ts'

// 子执行独占实例，任务租约留在根执行上。
export class ChildRuns {
  readonly #collaborationStore: CollaborationStore
  private readonly db: Database
  private readonly access: Access
  private readonly runtime: RuntimeControl
  constructor(db: Database, access: Access, runtime: RuntimeControl) {
    this.#collaborationStore = new CollaborationStore(db)
    this.db = db
    this.access = access
    this.runtime = runtime
  }

  root(tenant: string, execution: string) {
    const root = this.#collaborationStore.collabRoot({
      tenantId: tenant,
      jobId: execution,
      nowMs: Date.now(),
    })
    if (!root) throw new Failure(409, 'EXECUTION_EXPIRED')
    return root
  }

  start(
    a: Actor,
    child: Selection,
    root: Views['CollabRootView'],
    job: string,
    parent: string,
    step: string,
    digest: string,
    paused?: string,
  ) {
    const { runtime } = this
    const t = a.tenant,
      s = space(child.executor),
      device = root.node_id
    const delegation = paused ?? Database.id(),
      now = Date.now()
    let deadline = Math.min(
      root.job_until,
      root.instance_until,
      root.deadline_ms - 1000 * root.reserve_seconds,
    )
    if (deadline <= now) throw conflict()
    if (paused)
      changed(
        this.#collaborationStore.collabConsume({
          resumedMs: now,
          tenantId: t,
          delegationId: delegation,
          expiresMs: now,
        }),
      )
    const lease = runtime.startDelegate(
      a,
      child,
      paused ? Database.id() : delegation,
      job,
      delegation,
      device,
      deadline,
      now,
    )
    const { run } = lease
    deadline = lease.deadline
    if (paused)
      changed(
        this.#collaborationStore.collabResume({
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
        this.#collaborationStore.collabStart({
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
    const row = found(this.#collaborationStore.collabChild({ tenantId: t, delegationId: delegation }))
    if (row.deadline_ms <= Date.now() || row.outcome != null) throw new Failure(409, 'EXECUTION_EXPIRED')
    return row
  }

  pause(t: string, delegation: string, reason: string, expires: number) {
    const now = Date.now()
    if (now >= expires) throw Failure.forbidden()
    changed(
      this.#collaborationStore.collabPause({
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
    const { runtime, access } = this
    const success = waiting || verdict != null
    const row = success
      ? this.live(t, delegation)
      : this.#collaborationStore.collabChild({ tenantId: t, delegationId: delegation })
    if (!row) return
    const actor = row.actor,
      state = success ? 'done' : 'aborted'
    const owner = {
      tenant: t,
      actor,
      space: row.consumer_space,
      sessionId: '',
      identityEpoch: 0,
      node: false,
    }
    const now = Date.now()
    runtime.finishDelegate(owner, row, success, now)
    changed(
      this.#collaborationStore.collabChange({
        state: waiting ? 'waiting' : state,
        tenantId: t,
        delegationId: delegation,
        previousState: 'running',
      }),
    )
    if (waiting) return
    const proof = success ? access.putContent(owner, 'verdict', { result: verdict }) : null
    changed(
      this.#collaborationStore.collabReceipt({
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
        for (const row of this.#collaborationStore.collabStale({ tenantId: t, deadlineMs: Date.now() }))
          this.finish(t, row.delegation_id, null)
      })
    }
  }
}
