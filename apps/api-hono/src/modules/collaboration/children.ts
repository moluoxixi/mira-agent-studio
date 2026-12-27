import {
  Database,
  Failure,
  changed,
  conflict,
  found,
  hash,
  id,
  space,
  type Db03Actor,
  type Row,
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
    const root = this.db.one('collab.root', tenant, execution, Date.now())
    if (!root) throw new Failure(409, 'EXECUTION_EXPIRED')
    return root
  }

  start(
    a: Db03Actor,
    child: Selection,
    root: Row,
    job: string,
    parent: string,
    step: string,
    digest: string,
    paused?: string,
  ) {
    const { db, runtime, access } = this
    const t = a.tenant,
      s = space(child.executor),
      device = root.text('node_id')
    const delegation = paused ?? Database.id(),
      key = Database.id(),
      instance = Database.id(),
      now = Date.now()
    let deadline = Math.min(
      root.number('job_until'),
      root.number('instance_until'),
      root.number('deadline_ms') - 1000 * root.number('reserve_seconds'),
    )
    if (deadline <= now) throw conflict()
    if (paused) changed(db.update('collab.consume', now, t, delegation, now))
    const run = runtime.isolateDelegate(a, child, paused ? Database.id() : delegation, job)
    const proof = found(db.one('runtime.isolation', t, s, run))
    deadline = Math.min(deadline, proof.number('expires_ms'))
    runtime.enqueue(a, child, run, delegation)
    const workspace = found(db.one('runtime.job', t, s, run)).text('workspace_id')
    access.member({ tenant: t, actor: device, space: s, sessionId: '', identityEpoch: 0, node: true }, s)
    changed(db.update('runtime.node', t, s, device, now))
    changed(db.update('runtime.claim', t, s, run, Date.now()))
    changed(db.update('runtime.allocate', t, s, key, workspace, Database.id(), instance, deadline))
    changed(db.update('runtime.capacity', t, s, key, now))
    changed(db.update('runtime.run', t, s, run, run, device, 'active', now, deadline))
    changed(db.update('runtime.instance', t, s, instance, run, key, 1))
    changed(db.update('runtime.instanceLease', t, s, instance, Database.id(), device, deadline))
    const evidence = hash('local', proof.text('file_key'), run)
    changed(db.update('runtime.record', 'active', evidence, t, s, key, 1, instance, 1))
    changed(db.update('runtime.observe', t, s, key, 1, Database.id(), 'created', evidence, now))
    if (paused)
      changed(db.update('collab.resume', root.text('run_id'), parent, run, deadline, t, delegation, s))
    else
      changed(
        db.update(
          'collab.start',
          t,
          delegation,
          job,
          step,
          1,
          parent,
          root.text('run_id'),
          'internal',
          a.actor,
          child.agent,
          child.version,
          child.id,
          digest,
          Database.id(),
          run,
          s,
          'running',
          now,
          deadline,
        ),
      )
    return { id: delegation, run }
  }

  live(t: string, delegation: string) {
    const row = found(this.db.one('collab.child', t, delegation))
    if (row.number('deadline_ms') <= Date.now() || row.fields.outcome != null)
      throw new Failure(409, 'EXECUTION_EXPIRED')
    return row
  }

  pause(t: string, delegation: string, reason: string, expires: number) {
    const now = Date.now()
    if (now >= expires) throw Failure.forbidden()
    changed(this.db.update('collab.pause', reason, now, expires, t, delegation))
    this.finish(t, delegation, null, true)
  }
  finish(t: string, delegation: string, verdict: string | null, waiting = false) {
    const { db, runtime, access } = this
    const success = waiting || verdict != null
    const row = success ? this.live(t, delegation) : db.one('collab.child', t, delegation)
    if (!row) return
    const run = row.text('child_run'),
      s = row.text('child_space'),
      key = row.text('resource_key')
    const request = Database.id(),
      actor = row.text('actor'),
      state = success ? 'done' : 'aborted'
    const owner = {
      tenant: t,
      actor,
      space: row.text('consumer_space'),
      sessionId: '',
      identityEpoch: 0,
      node: false,
    }
    const now = Date.now(),
      epoch = row.number('owner_epoch'),
      rev = row.number('rev')
    changed(db.update('runtime.finish', t, s, run, state, now))
    changed(db.update('runtime.retire', t, s, key, epoch, rev))
    changed(db.update('runtime.releaseIntent', t, s, key, epoch, request, actor, now))
    runtime.releaseIsolated(owner, run, success)
    changed(db.update('runtime.observe', t, s, key, epoch, request, 'released', hash(run, request), now))
    changed(db.update('runtime.releaseReceipt', now, t, s, key, epoch, actor))
    changed(db.update('runtime.release', t, s, key, epoch, rev + 1))
    changed(db.update('runtime.free', now, t, s, key))
    changed(db.update('runtime.stopInstanceLease', now, t, s, row.text('instance_id'), row.text('lease_id')))
    changed(db.update('runtime.stopInstance', now, state, t, s, row.text('instance_id'), epoch))
    changed(db.update('runtime.state', 'released', t, s, run, 'active'))
    changed(db.update('runtime.end', state, t, s, run))
    changed(db.update('collab.change', waiting ? 'waiting' : state, t, delegation, 'running'))
    if (waiting) return
    const proof = success ? access.putContent(owner, 'verdict', { result: verdict }) : null
    changed(db.update('collab.receipt', t, delegation, 1, state, proof, null, null, now))
  }

  tick() {
    for (const tenant of this.db.config.tenants) {
      const t = id(tenant, 'tenant')
      this.db.transaction(() => {
        for (const row of this.db.all('collab.stale', t, Date.now()))
          this.finish(t, row.text('delegation_id'), null)
      })
    }
  }
}
