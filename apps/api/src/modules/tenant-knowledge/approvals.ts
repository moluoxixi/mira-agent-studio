import { randomUUID } from 'node:crypto'
import { readFileSync } from 'node:fs'
import {
  type Actor,
  type Deployment,
  Failure,
  hash,
  id,
  parseObject,
  positive,
  requireThat,
  shape,
} from './access.ts'
import type { PlatformDatabase } from './database.ts'
import { type JobFacts, scope } from './job-facts.ts'

type Row = Record<string, unknown>
type Rule = { assignee: string; ttl: number }
type Command = {
  jobId: string
  expectedRevision: number
  commandId: string
  action: 'approve' | 'reject' | 'retry' | 'cancel'
  approvalId: string | null
  digest: string
}
function current(ok: unknown): asserts ok {
  requireThat(ok, 'RECONFIRM_REQUIRED')
}
function allowed(ok: unknown): asserts ok {
  requireThat(ok, 'FORBIDDEN')
}

function policy(u: Actor) {
  const rules = new Map<string, Rule>(),
    file = process.env.MIRA_APPROVAL_POLICY
  if (!file) return rules
  try {
    const cfg = parseObject(readFileSync(file))
    shape(cfg, 'version', 'rules')
    requireThat(cfg.version === 1 && Array.isArray(cfg.rules))
    const keys = new Set<string>()
    for (const rule of cfg.rules) {
      shape(rule, 'tenant', 'team', 'agentId', 'assignee', 'ttlSeconds')
      const tenant = id(rule.tenant, true),
        team = id(rule.team, true),
        agentId = id(rule.agentId),
        assignee = id(rule.assignee)
      const ttl = positive(rule.ttlSeconds) * 1000,
        key = [tenant, team, agentId].join('/')
      requireThat(Number.isSafeInteger(Date.now() + ttl) && !keys.has(key))
      keys.add(key)
      if (tenant === u.tenant && team === u.team) rules.set(agentId, { assignee, ttl })
    }
    return rules
  } catch {
    throw new Failure('CAPABILITY_UNAVAILABLE')
  }
}
function command(op: string, body: unknown): Command {
  requireThat(op === 'decide' || op === 'retry' || op === 'cancel', 'NOT_VISIBLE')
  shape(
    body,
    'jobId',
    'expectedRevision',
    'commandId',
    ...(op === 'decide' ? ['approvalRequestId', 'decision'] : []),
  )
  const jobId = id(body.jobId),
    expectedRevision = positive(body.expectedRevision),
    commandId = id(body.commandId)
  const approvalId = op === 'decide' ? id(body.approvalRequestId) : null
  if (op === 'decide') requireThat(body.decision === 'approve' || body.decision === 'reject')
  const action = op === 'decide' ? (body.decision as 'approve' | 'reject') : op
  return {
    jobId,
    expectedRevision,
    commandId,
    action,
    approvalId,
    digest: hash('job.command.v1', jobId, String(expectedRevision), action, approvalId ?? ''),
  }
}

// Stage 1 only. An attempt with any lease, run, step or wait belongs to the
// execution protocol and must never be closed or retried through this path.
export class ApprovalsService {
  readonly config: Deployment
  readonly db: PlatformDatabase
  readonly facts: JobFacts
  constructor(config: Deployment, db: PlatformDatabase, facts: JobFacts) {
    this.config = config
    this.db = db
    this.facts = facts
  }
  private job(u: Actor, jobId: string) {
    const row = this.db.get('cvJob', ...scope(u), jobId)
    requireThat(row, 'NOT_VISIBLE')
    return row
  }
  private available(u: Actor, job: Row) {
    return this.db.get('apAvailable', ...scope(u), String(job.job_id), Number(job.current_attempt))
  }
  private assigneeRevision(u: Actor, assignee: string, enroll = false) {
    const reviewer = this.config.principal(...scope(u), assignee).identity
    allowed(reviewer.admin)
    if (enroll) this.db.authorize(reviewer)
    const grant = this.db.get('authorized', ...scope(u), assignee, hash(u.tenant, assignee))
    allowed(grant && !this.db.get('dirStale', u.tenant, assignee, Date.now()))
    return Number(grant.access_rev)
  }
  private basis(u: Actor, job: Row, r: Row, rule: Rule, access: number) {
    return hash(
      'job.approval.v1',
      ...scope(u),
      String(r.approval_id),
      String(job.job_id),
      String(r.attempt),
      String(job.actor),
      String(job.auth_rev),
      String(job.agent_id),
      String(job.agent_ver),
      String(job.binding_hash),
      String(job.request_hash),
      String(job.request_body),
      rule.assignee,
      String(access),
      String(rule.ttl),
      String(r.opened_ms),
      String(r.expires_ms),
    )
  }
  // Called after submission and attempt insertion, inside the submitting transaction.
  queue(u: Actor, jobId: string, attempt: number, agentId: string): string {
    const rule = policy(u).get(agentId)
    const job = this.job(u, jobId)
    current(
      job.actor === u.actor &&
        job.agent_id === agentId &&
        job.current_attempt === attempt &&
        job.closed_ms === null &&
        job.state === 'queued' &&
        this.available(u, job),
    )
    if (!rule) {
      current(!this.db.get('apRequired', ...scope(u), jobId))
      return 'queued'
    }
    allowed(rule.assignee !== u.actor)
    const access = this.assigneeRevision(u, rule.assignee, true)
    const now = Date.now(),
      expires = now + rule.ttl,
      approvalRequestId = randomUUID()
    const stamp = this.basis(
      u,
      job,
      { approval_id: approvalRequestId, attempt, opened_ms: now, expires_ms: expires },
      rule,
      access,
    )
    const basis = this.facts.put(u, 'job.approval', {
      stamp,
      requestBody: job.request_body,
      requestHash: job.request_hash,
    })
    current(this.db.run('apState', 'approval', now, ...scope(u), jobId, attempt, 'queued') === 1)
    this.db.run(
      'apOpen',
      ...scope(u),
      approvalRequestId,
      jobId,
      attempt,
      u.actor,
      rule.assignee,
      stamp,
      basis,
      now,
      expires,
      now,
      now,
    )
    this.facts.event(u, jobId, attempt, 'approval.requested', {
      approvalRequestId,
      assignee: rule.assignee,
      expiresAt: expires,
    })
    return 'approval'
  }
  // A queued flag is not an execution grant. Verify the original decision and
  // its durable command under the current policy at each execution boundary.
  executionProof(u: Actor, jobId: string, attempt: number) {
    const job = this.job(u, jobId)
    current(job.current_attempt === attempt && job.closed_ms === null)
    const rule = policy(u).get(String(job.agent_id))
    if (!rule) {
      current(!this.db.get('apRequired', ...scope(u), jobId))
      return hash('job.auto.v1', ...scope(u), jobId, String(attempt), String(job.request_hash))
    }
    const rows = this.db.all('apExecution', ...scope(u), jobId, attempt)
    current(rows.length === 1)
    const r = rows[0],
      now = Date.now()
    allowed(this.validReviewer(u, job, r, rule))
    current(Number(r.decided_ms) <= now && now < Number(r.expires_ms))
    const digest = hash('job.command.v1', jobId, String(r.expected_rev), 'approve', String(r.approval_id))
    const proof = hash('job.command.proof', ...scope(u), rule.assignee, String(r.command_id), digest)
    const receipt = this.facts.read(u, String(r.result_ref), 'job.command')
    current(
      r.request_hash === digest &&
        r.proof_ref === proof &&
        receipt.jobId === jobId &&
        receipt.attempt === attempt &&
        receipt.state === 'queued' &&
        receipt.revision === Number(r.expected_rev) + 1,
    )
    return proof
  }
  handle(bearer: string | undefined, op: string, body: unknown) {
    const u = this.config.authenticate(bearer).identity
    const result = this.db.transaction(() => {
      this.db.authorize(u)
      if (op === 'pending') {
        allowed(u.admin)
        shape(body)
        return this.pending(u)
      }
      return this.apply(u, command(op, body))
    })
    // Timeouts are durable even when the submitter must refresh the stale page.
    if (result instanceof Failure) throw result
    return result
  }
  private validReviewer(u: Actor, job: Row, r: Row, rule: Rule | undefined) {
    if (!rule || rule.assignee !== r.assignee || r.applicant !== job.actor || r.assignee === job.actor)
      return false
    try {
      const revision = this.assigneeRevision(u, rule.assignee)
      const stamp = this.basis(u, job, r, rule, revision)
      const content = this.facts.read(u, String(r.basis), 'job.approval')
      return (
        r.basis_hash === stamp &&
        content.stamp === stamp &&
        content.requestBody === job.request_body &&
        content.requestHash === job.request_hash
      )
    } catch (error) {
      if (error instanceof Failure && error.code === 'FORBIDDEN') return false
      throw error
    }
  }
  private closeRequest(u: Actor, r: Row, state: string, proof: string, now: number) {
    current(
      this.db.run(
        'apResolve',
        state,
        proof,
        now,
        now,
        ...scope(u),
        String(r.job_id),
        Number(r.attempt),
        String(r.approval_id),
      ) === 1,
    )
  }
  private invalidate(u: Actor, r: Row, why: 'expired' | 'invalid', now: number) {
    const jobId = String(r.job_id),
      approvalRequestId = String(r.approval_id),
      attempt = Number(r.attempt)
    const proof = hash('job.approval.close', approvalRequestId, why)
    this.closeRequest(u, r, why, proof, now)
    this.facts.event(u, jobId, attempt, 'approval.' + why, { approvalRequestId })
    this.facts.finish(u, jobId, attempt, 'error', proof)
  }
  private pending(u: Actor) {
    const rules = policy(u),
      items = []
    for (const r of this.db.all('apPending', ...scope(u))) {
      const jobId = String(r.job_id),
        job = this.job(u, jobId)
      if (job.state !== 'approval' || !this.available(u, job)) continue
      const rule = rules.get(String(job.agent_id)),
        now = Date.now()
      if (Number(r.expires_ms) <= now) {
        this.invalidate(u, r, 'expired', now)
        continue
      }
      if (!this.validReviewer(u, job, r, rule)) {
        this.invalidate(u, r, 'invalid', now)
        continue
      }
      if (r.assignee !== u.actor) continue
      try {
        this.facts.verify(u, jobId)
        const original = this.facts.request(u, jobId)
        items.push({
          approvalRequestId: r.approval_id,
          jobId,
          requester: r.applicant,
          text: original.text,
          agentId: job.agent_id,
          agentVersion: job.agent_ver,
          attempt: r.attempt,
          revision: job.rev,
          expiresAt: r.expires_ms,
        })
      } catch (error) {
        if (!(error instanceof Failure)) throw error
      }
    }
    return { items }
  }
  private apply(u: Actor, c: Command) {
    const { jobId, expectedRevision: rev, action, approvalId, commandId, digest } = c
    const job = this.job(u, jobId),
      attempt = Number(job.current_attempt)
    const r = approvalId ? this.db.get('apRequest', ...scope(u), jobId, approvalId) : undefined
    if (approvalId) {
      allowed(u.admin)
      requireThat(r, 'NOT_VISIBLE')
      allowed(r.assignee === u.actor && r.applicant === job.actor && job.actor !== u.actor)
    } else allowed(job.actor === u.actor)
    const prior = this.db.get('apCommand', ...scope(u), u.actor, commandId)
    const rule = r ? policy(u).get(String(job.agent_id)) : undefined
    if (prior) {
      // Reading the original minimal receipt is independent of the current
      // round and execution availability. A replaced principal cannot read it.
      allowed(job.session_state !== 'archived')
      if (r) allowed(this.validReviewer(u, job, r, rule))
      else
        allowed(
          this.db.get('authorized', ...scope(u), u.actor, hash(u.tenant, u.actor))?.access_rev ===
            job.auth_rev,
        )
      requireThat(prior.request_hash === digest && prior.job_id === jobId, 'SUBMISSION_CONFLICT')
      const result = this.facts.read(u, String(prior.result_ref), 'job.command')
      allowed(result.jobId === jobId && result.revision === rev + 1)
      return { jobId, attempt: result.attempt, state: result.state, revision: result.revision }
    }
    if (action === 'cancel') {
      // An unclaimed job must be withdrawable even after its destination was suspended.
      allowed(
        this.db.get('authorized', ...scope(u), u.actor, hash(u.tenant, u.actor))?.access_rev === job.auth_rev,
      )
      current(job.session_state === 'open' && job.current_round === job.round_no)
    } else this.facts.verify(u, jobId)
    current(job.rev === rev && this.available(u, job))
    const proof = hash('job.command.proof', ...scope(u), u.actor, commandId, digest)
    if (r) {
      current(
        job.closed_ms === null && job.state === 'approval' && r.state === 'pending' && r.attempt === attempt,
      )
      const active = this.validReviewer(u, job, r, rule),
        now = Date.now()
      current(now >= Number(r.opened_ms))
      if (!active || now >= Number(r.expires_ms)) {
        this.invalidate(u, r, active ? 'expired' : 'invalid', now)
        return new Failure('RECONFIRM_REQUIRED')
      }
      const state = action === 'approve' ? 'approved' : 'rejected'
      this.closeRequest(u, r, state, proof, now)
      this.facts.event(u, jobId, attempt, state, { approvalRequestId: approvalId, by: u.actor })
      if (action === 'approve') {
        current(this.db.run('apState', 'queued', now, ...scope(u), jobId, attempt, 'approval') === 1)
        current(this.db.run('apAdvance', now, ...scope(u), jobId, attempt, rev) === 1)
      } else this.facts.finish(u, jobId, attempt, 'rejected', proof)
    } else if (action === 'cancel') {
      current(job.closed_ms === null && (job.state === 'approval' || job.state === 'queued'))
      const now = Date.now()
      const count = this.db.run('apWithdraw', proof, now, now, ...scope(u), jobId, attempt)
      current(count === (job.state === 'approval' ? 1 : 0))
      this.facts.finish(u, jobId, attempt, 'cancelled', proof)
    } else {
      current(job.closed_ms !== null && this.db.get('apTerminal', ...scope(u), jobId, attempt))
      const now = Date.now()
      current(this.db.run('apReopen', now, ...scope(u), jobId, attempt, rev) === 1)
      this.db.run('apAttempt', ...scope(u), jobId, attempt + 1, now, now)
      this.facts.event(u, jobId, attempt + 1, 'retried', { previousAttempt: attempt })
      this.queue(u, jobId, attempt + 1, String(job.agent_id))
    }
    const after = this.job(u, jobId)
    current(after.rev === rev + 1)
    const result = { jobId, attempt: after.current_attempt, revision: after.rev, state: after.state }
    const key = this.facts.put(u, 'job.command', result)
    this.db.run(
      'apReceipt',
      ...scope(u),
      u.actor,
      commandId,
      jobId,
      attempt,
      action,
      approvalId,
      rev,
      digest,
      key,
      Date.now(),
    )
    return result
  }
}
