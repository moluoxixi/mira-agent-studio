import { randomUUID } from 'node:crypto'
import { type Actor, type Deployment, Failure, hash, requireThat } from './access.ts'
import type { ApprovalsService } from './approvals.ts'
import type { PlatformDatabase } from './database.ts'
import type { JobFacts } from './job-facts.ts'
import type { Cleanup, Mount, NodeGrant, Save, Ticket } from './runtime-types.ts'
import type { WorkspaceService } from './workspace.ts'

type Row = Record<string, unknown>
const scope = (g: NodeGrant): [string, string] => [g.tenant, g.team]
const actor = (g: NodeGrant): Actor => ({
  tenant: g.tenant,
  team: g.team,
  actor: g.nodeId,
  admin: false,
  read: false,
})
const identity = (g: NodeGrant) => hash('runtime.node.v1', ...scope(g), g.nodeId)
const stamp = (ticket: Ticket, mount: Mount, stage: string, ...values: string[]) =>
  hash('reference-node-v1', ticket.runId, ticket.instanceId, stage, mount.requestHash, ...values)
function current(ok: unknown): asserts ok {
  requireThat(ok, 'RECONFIRM_REQUIRED')
}
function matches(ok: unknown): asserts ok {
  requireThat(ok, 'SUBMISSION_CONFLICT')
}
function known(ok: unknown): asserts ok {
  requireThat(ok, 'NOT_VISIBLE')
}
const ticket = (row: Row): Ticket => ({
  jobId: String(row.job_id),
  attempt: Number(row.attempt),
  runId: String(row.run_id),
  instanceId: String(row.instance_id),
  leaseId: String(row.lease_id),
  instanceLeaseId: String(row.instance_lease),
  jobEpoch: Number(row.job_epoch),
  instanceEpoch: Number(row.instance_epoch),
})
function requestHash(g: NodeGrant, t: Ticket, allocation: string, auth: string, row: Row) {
  return hash(
    'runtime.allocation.v1',
    identity(g),
    allocation,
    t.jobId,
    String(t.attempt),
    t.runId,
    t.instanceId,
    t.leaseId,
    t.instanceLeaseId,
    String(t.jobEpoch),
    String(t.instanceEpoch),
    String(row.binding_hash),
    String(row.provider),
    String(row.account_scope),
    String(row.region),
    String(row.image_digest),
    auth,
  )
}
function sameFields<T extends object>(expected: T, actual: T) {
  return (Object.keys(expected) as (keyof T)[]).every((key) => actual[key] === expected[key])
}

// One isolated rehearsal slot. All methods run in the caller's transaction.
// The node never supplies an execution identity, a business action or an answer.
export class RuntimeJobsService {
  readonly db: PlatformDatabase
  readonly facts: JobFacts
  readonly approvals: ApprovalsService
  readonly workspace: WorkspaceService
  constructor(
    _config: Deployment,
    db: PlatformDatabase,
    facts: JobFacts,
    approvals: ApprovalsService,
    workspace: WorkspaceService,
  ) {
    this.db = db
    this.facts = facts
    this.approvals = approvals
    this.workspace = workspace
  }

  private record(g: NodeGrant, instanceId: string) {
    const r = this.db.get('rjTicket', ...scope(g), g.nodeId, instanceId)
    known(r && r.job_holder === g.nodeId && r.instance_holder === g.nodeId && r.identity_ref === identity(g))
    known(r.request_hash === requestHash(g, ticket(r), String(r.allocation_id), String(r.auth_ref), r))
    return r
  }
  private lookup(g: NodeGrant, t: Ticket) {
    const row = this.record(g, t.instanceId)
    known(sameFields(ticket(row), t))
    return row
  }
  private authority(g: NodeGrant, r: Row) {
    requireThat(g.suiteIds.includes(String(r.suite_id)), 'FORBIDDEN')
    const u = actor(g),
      jobId = String(r.job_id)
    // Inspect approval receipts before resolving any environment or enrolling an identity.
    const proof = this.approvals.executionProof(u, jobId, Number(r.attempt))
    this.facts.verify(u, jobId)
    return proof
  }
  private live(g: NodeGrant, r: Row) {
    current(
      r.node_state === 'ready' &&
        r.boot_epoch === r.current_boot &&
        r.stop_requested === 0 &&
        r.current_attempt === r.attempt &&
        r.closed_ms === null &&
        r.stopped_ref === null &&
        r.job_ended === null &&
        r.instance_ended === null,
    )
    current(this.authority(g, r) === r.auth_ref)
    const now = Date.now()
    current(Number(r.job_expires) > now && Number(r.instance_expires) > now)
  }
  verify(g: NodeGrant, t: Ticket) {
    const r = this.lookup(g, t)
    current(
      (r.state === 'running' && r.run_state === 'active' && r.instance_state === 'active') ||
        (r.state === 'finalizing' &&
          r.run_state === 'finalizing' &&
          (r.instance_state === 'finalizing' || r.instance_state === 'releasing')),
    )
    this.live(g, r)
    this.workspace.verify(g, t)
  }
  private phase(g: NodeGrant, t: Ticket, prior: string, next: string) {
    const now = Date.now()
    current(this.db.run('rjPhase', next, now, now, ...scope(g), t.jobId, t.attempt, prior) === 1)
    current(this.db.run('rjAdvance', now, ...scope(g), t.jobId, t.attempt) === 1)
    this.facts.event(actor(g), t.jobId, t.attempt, next, { runId: t.runId })
  }
  private run(g: NodeGrant, t: Ticket, prior: string, next: string, proof: string | null = null) {
    current(this.db.run('rjRunState', next, proof, Date.now(), ...scope(g), t.runId, prior) === 1)
  }
  private instance(g: NodeGrant, t: Ticket, prior: string, next: string, negative: string | null = null) {
    current(
      this.db.run('rjInstanceState', next, negative, Date.now(), ...scope(g), t.instanceId, prior) === 1,
    )
  }
  private reply(r: Row, mount: Mount) {
    return {
      state: r.state,
      ticket: ticket(r),
      mount,
      binding: {
        agentId: r.agent_id,
        agentVersion: r.agent_ver,
        environmentId: r.environment_id,
        environmentVersion: r.env_ver,
        suiteId: r.suite_id,
        suiteVersion: r.suite_ver,
        sandbox: r.provider,
        harness: r.harness_code,
        storageMode: r.storage_mode,
        suiteHash: r.suite_hash,
        imageDigest: r.image_digest,
      },
    }
  }
  claim(g: NodeGrant, requestId: string) {
    const team = scope(g),
      allocation = hash('runtime.claim.v1', ...team, g.nodeId, requestId)
    const prior = this.db.get('rjAllocation', ...team, g.nodeId, allocation)
    if (prior) {
      const row = this.record(g, String(prior.instance_id))
      return this.reply(row, this.workspace.plan(g, ticket(row)))
    }
    const at = Date.now()
    current(this.db.run('rjNode', g.nodeId, identity(g), at, at, at) === 1)
    if (this.db.get('rjOccupied', g.nodeId, ...team)) return { state: 'idle' }
    let blocked: Failure | undefined
    for (const r of this.db.all('rjCandidate', ...team, at)) {
      let authorization: string
      try {
        authorization = this.authority(g, r)
      } catch (error) {
        if (
          error instanceof Failure &&
          (error.isSuspended() || ['NOT_VISIBLE', 'FORBIDDEN', 'RECONFIRM_REQUIRED'].includes(error.code))
        )
          continue
        throw error
      }
      const t: Ticket = {
        jobId: String(r.job_id),
        attempt: Number(r.attempt),
        runId: randomUUID(),
        instanceId: randomUUID(),
        leaseId: randomUUID(),
        instanceLeaseId: randomUUID(),
        jobEpoch: 1,
        instanceEpoch: 1,
      }
      const now = Date.now(),
        end = now + g.leaseMs
      this.db.run('rjCandidateOpen')
      this.phase(g, t, 'queued', 'leasing')
      this.db.run(
        'rjJobLease',
        ...team,
        t.jobId,
        t.attempt,
        t.jobEpoch,
        t.leaseId,
        g.nodeId,
        now,
        end,
        now,
        now,
      )
      this.db.run(
        'rjRoot',
        ...team,
        t.runId,
        String(r.session_id),
        t.jobId,
        t.attempt,
        t.jobEpoch,
        randomUUID(),
        now,
        now,
      )
      this.db.run(
        'rjInstance',
        ...team,
        t.instanceId,
        t.runId,
        g.nodeId,
        allocation,
        requestHash(g, t, allocation, authorization, r),
        String(r.provider),
        String(r.account_scope),
        String(r.region),
        String(r.binding_hash),
        String(r.image_digest),
        authorization,
        end,
        now,
        now,
      )
      this.db.run(
        'rjInstanceLease',
        ...team,
        t.instanceId,
        t.instanceEpoch,
        t.instanceLeaseId,
        g.nodeId,
        now,
        end,
        now,
        now,
      )
      let mount: Mount
      try {
        mount = this.workspace.reserve(g, t)
      } catch (error) {
        // Only a business refusal from reserve may skip this candidate.
        // Storage, configuration and transaction failures abort the entire claim.
        if (!(error instanceof Failure && error.code === 'RECONFIRM_REQUIRED')) throw error
        this.db.run('rjCandidateRollback')
        this.db.run('rjCandidateClose')
        blocked = error
        continue
      }
      this.db.run('rjCandidateClose')
      return this.reply(this.lookup(g, t), mount)
    }
    if (blocked) throw blocked
    return { state: 'idle' }
  }
  mount(g: NodeGrant, t: Ticket, echo: Mount, resourceId: string, mountProof: string) {
    const r = this.lookup(g, t),
      mount = this.workspace.plan(g, t)
    this.live(g, r)
    matches(
      sameFields(mount, echo) && mountProof === stamp(t, mount, 'mount', mount.baseDigest, mount.historyHash),
    )
    const receipt = hash(
      'runtime.receipt.v1',
      String(r.provider),
      String(r.account_scope),
      String(r.region),
      resourceId,
    )
    if (r.state === 'running') {
      matches(r.provider_receipt === receipt && r.provider_ref === resourceId)
      return { state: 'running' }
    }
    current(r.state === 'leasing' && r.run_state === 'creating' && r.instance_state === 'creating')
    const key = hash('runtime.resource.v1', receipt),
      now = Date.now()
    matches(
      this.db.run(
        'rjResource',
        key,
        String(r.provider),
        String(r.account_scope),
        String(r.region),
        receipt,
        resourceId,
        now,
        now,
      ) === 1,
    )
    current(this.db.run('rjActivate', key, now, ...scope(g), t.instanceId) === 1)
    this.run(g, t, 'creating', 'active')
    this.phase(g, t, 'leasing', 'running')
    this.workspace.activate(g, t, echo, mountProof)
    return { state: 'running' }
  }
  private prepare(g: NodeGrant, t: Ticket, r: Row, abort: boolean) {
    current(r.state === 'running' || (abort && r.state === 'leasing'))
    const reason = abort ? 'failure' : 'complete',
      now = Date.now()
    const progress = this.facts.put(actor(g), 'job.progress', { runId: t.runId, attempt: t.attempt, reason })
    this.db.run(
      'rjFinishIntent',
      ...scope(g),
      t.runId,
      t.jobId,
      t.attempt,
      t.jobEpoch,
      reason,
      progress,
      now,
      now,
    )
    this.run(g, t, r.state === 'leasing' ? 'creating' : 'active', 'finalizing')
    if (r.resource_key) this.instance(g, t, 'active', 'finalizing')
    this.phase(g, t, r.state, 'finalizing')
  }
  freeze(g: NodeGrant, t: Ticket) {
    this.verify(g, t)
    const r = this.lookup(g, t)
    if (r.state !== 'finalizing') this.prepare(g, t, r, false)
    return { state: 'finalizing' }
  }
  private saved(g: NodeGrant, t: Ticket, r: Row, state: string, proof: string) {
    const now = Date.now()
    current(this.db.run('rjSaved', state, proof, now, ...scope(g), t.runId, t.jobEpoch) === 1)
    if (r.resource_key) {
      current(typeof r.provider_receipt === 'string' && typeof r.resource_key === 'string')
      this.db.run(
        'rjReleaseIntent',
        ...scope(g),
        t.instanceId,
        r.provider_receipt,
        r.resource_key,
        t.runId,
        t.instanceEpoch,
        randomUUID(),
        now,
        now,
      )
      this.instance(g, t, 'finalizing', 'releasing')
    }
  }
  save(g: NodeGrant, t: Ticket, data: Save) {
    this.verify(g, t)
    const r = this.lookup(g, t)
    current(r.state === 'finalizing' && r.reason === 'complete')
    matches(
      data.saveProof ===
        stamp(t, this.workspace.plan(g, t), 'save', data.digest, String(data.sizeBytes), data.historyHash),
    )
    if (r.save_state === 'committed') {
      matches(r.save_ref === data.saveProof)
      const checkpointVersion = this.workspace.version(g, t)
      current(checkpointVersion > 0)
      return { state: 'finalizing', checkpointVersion }
    }
    current(r.save_state === 'pending')
    const checkpointVersion = this.workspace.save(g, t, data)
    current(checkpointVersion > 0)
    this.saved(g, t, r, 'committed', data.saveProof)
    return { state: 'finalizing', checkpointVersion }
  }
  status(g: NodeGrant, t: Ticket) {
    const r = this.lookup(g, t)
    return { state: r.state, checkpointVersion: this.workspace.version(g, t) }
  }
  release(g: NodeGrant, t: Ticket, proofs: Cleanup, abort: boolean, answer: string) {
    let r = this.lookup(g, t)
    const mount = this.workspace.plan(g, t)
    matches(
      proofs.stopProof === stamp(t, mount, 'stop') &&
        proofs.detachProof === stamp(t, mount, 'detach') &&
        proofs.terminateProof === stamp(t, mount, 'terminate') &&
        proofs.cleanupProof === stamp(t, mount, 'cleanup'),
    )
    const proof = hash(
      'runtime.release.v1',
      proofs.stopProof,
      proofs.detachProof,
      proofs.terminateProof,
      proofs.cleanupProof,
    )
    if (r.state === 'done' || r.state === 'error') {
      current(
        r.instance_ended !== null &&
          r.job_ended !== null &&
          (r.resource_key
            ? r.release_state === 'proved' &&
              r.writer_stop_ref === proofs.stopProof &&
              r.detach_ref === proofs.detachProof &&
              r.terminate_ref === proofs.terminateProof &&
              r.local_ref === proofs.cleanupProof &&
              r.stopped_ref === proofs.terminateProof
            : r.negative_ref === proof),
      )
      return { state: r.state }
    }
    current(
      r.job_ended === null &&
        r.instance_ended === null &&
        r.current_attempt === t.attempt &&
        r.closed_ms === null,
    )
    // A revoked or expired holder may present cleanup evidence, never publish a result.
    if (!abort) {
      try {
        this.live(g, r)
      } catch (error) {
        if (!(error instanceof Failure)) throw error
        abort = true
      }
    }
    if (!abort)
      current(
        r.state === 'finalizing' &&
          r.save_state === 'committed' &&
          r.reason === 'complete' &&
          r.resource_key &&
          this.workspace.version(g, t) > 0 &&
          typeof answer === 'string' &&
          answer.length > 0,
      )
    if (r.state !== 'finalizing') {
      this.prepare(g, t, r, true)
      r = this.lookup(g, t)
    }
    if (r.save_state === 'pending') {
      current(abort)
      this.saved(g, t, r, r.resource_key ? 'gap' : 'unneeded', proof)
      r = this.lookup(g, t)
    }
    const team = scope(g),
      now = Date.now()
    if (r.resource_key) {
      current(
        typeof r.resource_key === 'string' &&
          typeof r.provider_receipt === 'string' &&
          typeof r.release_id === 'string',
      )
      current(
        this.db.run(
          'rjReleased',
          proofs.stopProof,
          proofs.detachProof,
          proofs.terminateProof,
          proofs.cleanupProof,
          now,
          ...team,
          t.instanceId,
          r.release_id,
          r.provider_receipt,
        ) === 1,
      )
      current(this.db.run('rjStopped', proofs.terminateProof, now, r.resource_key, r.provider_receipt) === 1)
    } else current(abort && r.instance_state === 'creating')
    this.workspace.release(g, t, proofs, abort)
    if (r.resource_key) this.instance(g, t, 'releasing', 'released')
    else this.instance(g, t, 'creating', 'failed', proof)
    this.run(g, t, 'finalizing', r.resource_key ? 'released' : 'failed', proof)
    current(
      this.db.run(
        'rjEndInstance',
        now,
        now,
        ...team,
        t.instanceId,
        t.instanceEpoch,
        t.instanceLeaseId,
        g.nodeId,
      ) === 1,
    )
    current(
      this.db.run('rjEndJob', now, now, ...team, t.jobId, t.attempt, t.jobEpoch, t.leaseId, g.nodeId) === 1,
    )
    const state = abort ? 'error' : 'done',
      u = actor(g)
    const seq = this.facts.event(u, t.jobId, t.attempt, 'closed', { state })
    current(
      this.db.run('rjTerminal', state, now, proof, seq, now, now, ...team, t.jobId, t.attempt, state) === 1,
    )
    this.facts.close(u, t.jobId, t.attempt, state, abort ? '' : answer, now)
    return { state }
  }
}
