import { createHash, timingSafeEqual } from 'node:crypto'
import { z } from 'zod'
import { requireThat } from '../tenant-knowledge/public.ts'
import { Sessions, code, now, random, hash, basic, type Request, type Person } from './session.ts'
import { action, inputs } from './contracts.ts'

const base = { jobId: code, attempt: z.int().positive() }
const command = z.discriminatedUnion('op', [
  z.strictObject({
    ...base,
    op: z.literal('propose'),
    id: code,
    agentId: code,
    action,
    args: z.unknown(),
    completion: z.literal('receipt').optional(),
    resume: z
      .strictObject({ task: code, runId: code, checkpoint: code.length(43), releaseRef: code.length(43) })
      .optional(),
  }),
  z.strictObject({
    ...base,
    op: z.literal('restored'),
    runId: code,
    instanceId: code,
    leaseId: code,
    checkpoint: code.length(43),
  }),
  z.strictObject({
    ...base,
    op: z.literal('release'),
    leaseId: code,
    runId: code,
    checkpoint: code.length(43),
    releaseRef: code.length(43),
  }),
])
type Work = {
  id: string
  actor: string
  action: string
  origin_hash: string
  chain: string
  state: string
  execution: string
  step: string
  attempt: number
}
const hex = (s: string) => createHash('sha256').update(s).digest('hex')
function valid(ok: unknown): asserts ok {
  requireThat(ok, 'RECONFIRM_REQUIRED')
}
type Row = Record<string, unknown>

// Only the registered execution controller can propose a step or attest to
// persistence and release. Its credential is never a user or a business token.
export class AgentWork extends Sessions {
  private evidence(p: Person, jobId: string, attempt: number) {
    const c = this.cfg,
      controller = c.controller
    valid(controller && p.actions.includes('platform.run'))
    const u = this.deployment.principal(c.tenant, c.team, p.actor).identity
    this.platform.authorize(u)
    const job = this.facts.job(u, jobId)
    valid(job.owner_id === p.actor && job.current_attempt === attempt && !job.closed_ms)
    this.facts.verify(u, jobId)
    const approved = this.approvals.executionProof(u, jobId, attempt)
    const paths = this.platform.all('cvPaths', c.tenant, c.team, String(job.session_id))
    const check = (step: string, action: string, digest: string) => {
      const targets = paths.filter(
        (b) => b.agent_id === step && (b.path_id === 'root' || b.parent_path === 'root'),
      )
      valid(targets.length === 1)
      const root = paths.find((b) => b.path_id === 'root')!,
        target = targets[0]
      const plan = root === target ? [root] : [root, target]
      for (const path of plan) {
        const grants = controller.grants.filter(
          (x) => x.agentId === path.agent_id && x.agentVersion === path.agent_ver,
        )
        requireThat(
          grants.length === 1 &&
            grants[0].until > now() &&
            grants[0].actions.includes(action) &&
            p.actions.includes(action),
          'FORBIDDEN',
        )
      }
      const chain = hash(
        JSON.stringify([controller.id, job.binding_hash, jobId, attempt, approved, target.path_id, digest]),
      )
      return { plan, chain }
    }
    return { u, job, check, controller }
  }
  private runs(job: string, attempt: number) {
    const c = this.cfg
    return this.platform.all('azRuns', c.tenant, c.team, job, attempt, c.controller!.id)
  }
  private summary(rows: Row[]) {
    return {
      leaseId: rows[0].lease_id,
      expiresAt: rows[0].expires_ms,
      runs: rows.map((x) => ({
        runId: x.run_id,
        agentId: x.agent_id,
        agentVersion: x.agent_ver,
        suiteId: x.suite_id,
        suiteVersion: x.suite_ver,
        environmentId: x.environment_id,
        environmentVersion: x.env_ver,
      })),
    }
  }
  protected async agentRequest(req: Request) {
    const c = this.cfg,
      db = this.platform
    const controller = c.controller
    requireThat(
      controller &&
        !req.origin &&
        timingSafeEqual(
          Buffer.from(hash(basic(controller.id, controller.key))),
          Buffer.from(hash(req.authorization ?? '')),
        ),
      'UNAUTHENTICATED',
    )
    const x = command.parse(req.body)
    const origin = this.db
      .prepare('SELECT * FROM agent_origin WHERE job=? AND tenant=? AND team=?')
      .get(x.jobId, c.tenant, c.team)
    requireThat(origin, 'NOT_VISIBLE')
    this.settleAgents()
    const scope = [c.tenant, c.team] as const
    const target = [...scope, x.jobId, x.attempt] as const
    if (x.op === 'restored') {
      const p = await this.current(String(origin.session))
      return db.transaction(() => {
        const { u } = this.evidence(p, x.jobId, x.attempt)
        const prior = db.get('azResumePrior', ...scope, x.jobId, x.attempt - 1, controller.id)
        const rows = this.runs(x.jobId, x.attempt)
        const row = rows[0]
        valid(
          rows.length === 1 &&
            row.run_id === x.runId &&
            row.state === 'active' &&
            !row.ended_ms &&
            row.lease_id === x.leaseId &&
            Number(row.expires_ms) > Date.now() &&
            prior?.state === 'consumed' &&
            prior.next_attempt === x.attempt &&
            prior.save_ref === x.checkpoint,
        )
        const task = String(row.wait_id)
        const digest = hash(
          JSON.stringify(['restored', x.jobId, x.attempt, x.leaseId, x.runId, x.checkpoint, x.instanceId]),
        )
        if (db.run('azMountAccept', digest, Date.now(), ...scope, x.jobId, task)) {
          this.facts.event(u, x.jobId, x.attempt, 'session.restored', {
            step: task,
            run: x.runId,
            checkpoint: x.checkpoint,
            proof: digest,
          })
        } else valid(db.get('azMountEvidence', ...scope, x.jobId, task)?.proof_ref === digest)
        return { restored: true }
      })
    }
    if (x.op === 'propose') {
      const p = await this.current(String(origin.session))
      const args = JSON.stringify(inputs[x.action].parse(x.args)),
        digest = hash(JSON.stringify([x.action, args, ...(x.completion ? [x.completion] : [])]))
      return this.transaction(() =>
        db.transaction(() => {
          if (x.resume) {
            const previous = x.attempt - 1,
              prior = x.resume,
              at = Date.now()
            valid(previous === 1 && !x.completion && x.action === 'stock.read' && x.id !== prior.task)
            const root = [...scope, x.jobId] as const
            const old = db.get('azResumePrior', ...root, previous, controller.id)
            valid(
              old &&
                old.run_id === prior.runId &&
                old.save_ref === prior.checkpoint &&
                old.outcome_ref === prior.releaseRef &&
                old.wait_id === prior.task &&
                !db.get('apRequired', ...root),
            )
            const draft = this.db
              .prepare(
                `SELECT chain,state FROM business_task WHERE id=? AND execution=? AND attempt=? AND step=?
               AND action='stock.read' AND origin_hash=? AND session=? AND revision IN (1,2)
               AND NOT EXISTS (SELECT 1 FROM dispatch_permit WHERE task=business_task.id)`,
              )
              .get(prior.task, x.jobId, previous, x.agentId, digest, p.session)
            valid(draft && hex(String(draft.chain)) === old.request_hash)
            if (old.state === 'ready') {
              const before = this.evidence(p, x.jobId, previous)
              valid(
                db.get('azSingle', ...root) &&
                  before.check(x.agentId, x.action, digest).chain === draft.chain,
              )
              const result = this.facts.put(before.u, 'job.tool', { task: prior.task, state: 'superseded' })
              valid(db.run('azResolveSteps', 'skipped', result, prior.checkpoint, at, ...root) === 1)
              valid(db.run('azConsumePrior', at, ...root, previous, prior.task) === 1)
              valid(db.run('azSupersede', at, at, ...root, previous) === 1)
              db.run('apAttempt', ...target, at, at)
              valid(db.run('azMove', at, ...root, previous) === 1)
              this.facts.event(before.u, x.jobId, x.attempt, 'session.resuming', {
                prior: prior.task,
                step: x.id,
              })
            } else valid(old.state === 'consumed' && old.next_attempt === x.attempt)
            if (draft.state === 'draft')
              valid(
                this.db
                  .prepare(
                    "UPDATE business_task SET state='cancelled',settled=1,revision=revision+1 WHERE id=? AND state='draft' AND revision=1",
                  )
                  .run(prior.task).changes,
              )
            else valid(old.state === 'consumed' && draft.state === 'cancelled')
          } else
            valid(!db.get('azResumePrior', ...scope, x.jobId, x.attempt - 1, controller.id)?.next_attempt)
          const { u, job, check } = this.evidence(p, x.jobId, x.attempt)
          const { chain, plan } = check(x.agentId, x.action, digest)
          const at = Date.now(),
            session = String(job.session_id),
            manifest = hex(chain)
          const rows = this.runs(x.jobId, x.attempt)
          if (rows.length) {
            valid(
              rows.length === plan.length &&
                rows[0].wait_id === x.id &&
                rows[0].manifest_hash === manifest &&
                !rows[0].ended_ms &&
                Number(rows[0].expires_ms) > at,
            )
          } else {
            valid(db.run(x.resume ? 'azResumeClaim' : 'azClaim', at, at, ...target, at) === 1)
            db.run('rjJobLease', ...target, 1, random(), controller.id, at, at + 300000, at, at)
            const root = random()
            for (const [index, path] of plan.entries()) {
              const child = index ? random() : null
              if (child) {
                db.run('azStep', ...scope, x.jobId, child, 'delegate', manifest, at, at)
                db.run(
                  'azDelegate',
                  ...scope,
                  child,
                  session,
                  x.jobId,
                  child,
                  path.path_id,
                  hex(String(path.path_id)),
                  manifest,
                  at,
                  at,
                )
              }
              db.run(
                'azRun',
                ...scope,
                child ? random() : root,
                session,
                x.jobId,
                x.attempt,
                child ? root : null,
                child,
                path.path_id,
                random(),
                at,
                at,
              )
            }
            db.run('azStep', ...scope, x.jobId, x.id, 'tool', manifest, at, at)
            const requirements = this.facts.put(u, 'job.handover', {
              step: x.id,
              chain,
              paths: plan.map((b) => b.path_id),
            })
            db.run(
              'azWait',
              ...scope,
              x.id,
              x.jobId,
              x.attempt,
              p.actor,
              job.auth_rev,
              requirements,
              manifest,
              at,
              at,
            )
            this.facts.event(u, x.jobId, x.attempt, 'tool.proposed', { step: x.id, agent: x.agentId })
          }
          if (x.completion) valid(x.action === 'stock.submit' && db.get('azSingle', ...scope, x.jobId))
          this.db
            .prepare(
              `INSERT OR IGNORE INTO business_task(id,tenant,team,actor,session,action,args,origin_hash,chain,state,created,execution,attempt,step,occurrence)
     VALUES(?,?,?,?,?,?,?,?,?,'draft',?,?,?,?,?)`,
            )
            .run(
              x.id,
              ...scope,
              p.actor,
              p.session,
              x.action,
              args,
              digest,
              chain,
              at,
              x.jobId,
              x.attempt,
              x.agentId,
              x.resume ? 2 : 1,
            )
          valid(
            this.db
              .prepare(
                "SELECT 1 FROM business_task WHERE id=? AND execution=? AND chain=? AND session=? AND state='draft'",
              )
              .get(x.id, x.jobId, chain, p.session),
          )
          if (x.completion) this.db.prepare('INSERT OR IGNORE INTO agent_answer(task) VALUES(?)').run(x.id)
          return this.summary(this.runs(x.jobId, x.attempt))
        }),
      )
    }
    const task = this.db
      .prepare(
        "SELECT * FROM business_task WHERE tenant=? AND team=? AND execution=? AND attempt=? AND chain<>'workbench' AND session=?",
      )
      .get(...target, origin.session) as unknown as Work | undefined
    valid(task)
    const result = db.transaction(() => {
      // An authenticated runner may only settle its original lease after logout.
      // No authority to continue the tool or fetch a credential is issued here.
      const u = this.deployment.principal(c.tenant, c.team, task.actor).identity
      const job = this.facts.job(u, x.jobId)
      valid(job.owner_id === task.actor && job.current_attempt === x.attempt)
      const rows = this.runs(x.jobId, x.attempt),
        row = rows.find((r) => r.run_id === x.runId)
      const at = Date.now()
      valid(
        row && row.wait_id === task.id && row.lease_id === x.leaseId && row.manifest_hash === hex(task.chain),
      )
      if (row.state === 'released') {
        valid(row.save_ref === x.checkpoint && row.outcome_ref === x.releaseRef)
        return { saved: true, complete: !!row.ended_ms }
      }
      valid(!row.ended_ms && Number(row.expires_ms) > at && row.state === 'active')
      const progress = this.facts.put(u, 'job.checkpoint', {
        run: x.runId,
        path: row.path_id,
        checkpoint: x.checkpoint,
        release: x.releaseRef,
      })
      db.run('azSeal', ...scope, x.runId, x.jobId, x.attempt, task.id, progress, x.checkpoint, at, at)
      valid(db.run('azRelease', x.releaseRef, at, ...target, x.runId) === 1)
      const complete = db.run('azPause', at, ...target) === 1
      if (complete) {
        valid(db.run('azEndLease', at, at, ...target, x.leaseId, at) === 1)
        valid(db.run('azWaitState', 'ready', at, ...target, task.id, 'collecting') === 1)
        this.facts.event(u, x.jobId, x.attempt, 'tool.handover', { step: task.id })
      }
      return { saved: true, complete }
    })
    if (result.complete) this.settleAgents()
    return result
  }
  protected validateAgent(p: Person, t: Work, continuing: boolean, observe = false) {
    const db = this.platform,
      c = this.cfg
    return db.transaction(() => {
      const { check, job } = this.evidence(p, t.execution, t.attempt)
      const { plan, chain } = check(t.step, t.action, t.origin_hash)
      const rows = this.runs(t.execution, t.attempt)
      valid(
        t.chain === chain &&
          rows.length === plan.length &&
          rows.every((r, i) => r.path_id === plan[i].path_id && r.manifest_hash === hex(t.chain)) &&
          db.get('azValidate', c.tenant, c.team, t.execution, t.attempt, t.id, t.id),
      )
      const complete =
        job.state === 'paused' &&
        rows.every(
          (r) =>
            r.wait_state === 'ready' && r.state === 'released' && r.save_ref && r.outcome_ref && r.ended_ms,
        )
      if (!observe)
        valid(
          complete ||
            (!continuing &&
              job.state === 'running' &&
              rows.every((r) => !r.ended_ms && Number(r.expires_ms) > Date.now() && r.state === 'active')),
        )
      return !!complete
    })
  }
  protected settleAgents() {
    const { tenant, team, revision } = this.cfg
    this.db
      .prepare(
        `UPDATE business_task SET state='cancelled',revision=revision+1 WHERE tenant=? AND team=?
    AND chain<>'workbench' AND settled=0 AND state IN ('draft','waiting','ready','expired')
    AND NOT EXISTS(SELECT 1 FROM web_session s WHERE s.session=business_task.session AND s.revision=? AND s.revoked IS NULL AND s.expires>?)`,
      )
      .run(tenant, team, revision, now())
    const pending = this.db
      .prepare(
        "SELECT * FROM business_task WHERE tenant=? AND team=? AND chain<>'workbench' AND settled=0 AND state IN ('cancelled','finished')",
      )
      .all(tenant, team) as unknown as Work[]
    for (const item of pending) this.finishAgent(item)
  }
  protected answer(t: Work, p: Person) {
    if (
      t.chain === 'workbench' ||
      t.state !== 'finished' ||
      !p.actions.includes('stock.receipt') ||
      !p.actions.includes('platform.run')
    )
      return
    const r = this.db.prepare('SELECT * FROM answer_evidence WHERE task=?').get(t.id)
    if (!r) return
    return r.settled ? 'closed' : r.eligible ? 'available' : 'awaiting_receipt'
  }
  protected complete(p: Person, t: Work, revision: number) {
    const state = this.answer(t, p)
    requireThat(state === 'available' || state === 'closed', 'SUBMISSION_CONFLICT')
    if (state === 'closed') return
    this.transaction(() => {
      valid(
        this.local(p.session) &&
          this.validateAgent(p, t, true) &&
          this.platform.get('azSingle', this.cfg.tenant, this.cfg.team, t.execution),
      )
      const r = this.db.prepare('SELECT * FROM answer_evidence WHERE task=? AND eligible=1').get(t.id)
      valid(r)
      const digest = hash(String(r.receipt_result))
      valid(
        this.db
          .prepare(
            `UPDATE agent_answer SET decision=?,revision=?,accepted=? WHERE task=? AND decision IS NULL`,
          )
          .run(digest, revision, now(), t.id).changes ||
          (r.decision === digest && r.revision === revision),
      )
    })
    this.finishAgent(t)
  }
  protected finishAgent(t: Work) {
    if (t.chain === 'workbench' || !['cancelled', 'finished'].includes(t.state)) return
    const answer =
      t.state === 'finished'
        ? this.db.prepare('SELECT * FROM agent_answer WHERE task=?').get(t.id)
        : undefined
    if (answer && !answer.decision) return
    const c = this.cfg,
      db = this.platform
    const closed = db.transaction(() => {
      const u = this.deployment.principal(c.tenant, c.team, t.actor).identity
      const job = this.facts.job(u, t.execution)
      valid(job.owner_id === t.actor && job.current_attempt === t.attempt)
      if (job.closed_ms) return true
      if (job.state !== 'paused') return false
      const at = Date.now(),
        ok = t.state === 'finished',
        state = ok ? 'done' : 'cancelled'
      if (answer) valid(db.get('azSingle', c.tenant, c.team, t.execution))
      const proof = hex(t.id + '|' + t.chain + '|' + t.state + (answer ? '|' + answer.decision : ''))
      const scope = [c.tenant, c.team, t.execution, t.attempt] as const
      valid(db.run('azWaitState', ok ? 'consumed' : 'cancelled', at, ...scope, t.id, 'ready') === 1)
      const result = this.facts.put(u, 'job.tool', { task: t.id, state: t.state })
      valid(
        db.run(
          'azResolveSteps',
          ok ? 'confirmed' : 'skipped',
          result,
          proof,
          at,
          c.tenant,
          c.team,
          t.execution,
        ) > 0,
      )
      db.run('azResolveDelegate', state, at, c.tenant, c.team, t.execution)
      const seq = this.facts.event(u, t.execution, t.attempt, 'closed', { state })
      valid(db.run('azFinish', state, at, proof, seq, at, at, ...scope) === 1)
      this.facts.close(
        u,
        t.execution,
        t.attempt,
        state,
        answer
          ? '已按仓储出库回执办结，请在任务中心查看原单。'
          : ok
            ? '本次工具调用已结束。请在任务中心核对业务进度和回执。'
            : '',
        at,
      )
      return true
    })
    if (closed)
      this.db.prepare('UPDATE business_task SET settled=1 WHERE id=? AND state=?').run(t.id, t.state)
  }
}
