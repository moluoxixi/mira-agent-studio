import { randomUUID } from 'node:crypto'
import { isDeepStrictEqual } from 'node:util'
import { type Actor, type Deployment, hash, requireThat } from './access.ts'
import type { PlatformDatabase } from './database.ts'
import type { JobFacts } from './job-facts.ts'
import type { Cleanup, Mount, NodeGrant, Save, Ticket } from './runtime-types.ts'

type Row = Record<string, unknown>
type Base = Pick<Mount, 'historyHash' | 'copyId' | 'baseDigest'>
const scope = (g: NodeGrant): [string, string] => [g.tenant, g.team]
const owner = (g: NodeGrant, row: Row): Actor => ({
  tenant: g.tenant,
  team: g.team,
  actor: String(row.owner_id),
  admin: false,
  read: false,
})
const hex = (s: unknown): s is string => typeof s === 'string' && /^[a-f0-9]{64}$/.test(s)
function check(value: unknown): asserts value {
  requireThat(value, 'RECONFIRM_REQUIRED')
}
const proof = (run: string, instance: string, stage: string, request: string, ...more: string[]) =>
  hash('reference-node-v1', run, instance, stage, request, ...more)
const identity = (g: NodeGrant, kind: string, workspace: string, copy: string) =>
  hash('reference-disk-v1', g.nodeId, kind, workspace, copy)
function manifest(digest: string, history: string, workspace: string, base: number) {
  return {
    files: [{ path: 'history.enc', action: 'write', hash: digest, format: 'rehearsal-v1' }],
    last: history,
    steps: [],
    results: [],
    from: base ? [{ id: workspace, version: String(base) }] : [],
  }
}

// Internal SQL only. RuntimeJobs owns the transaction, identity reload and node authorization.
export class WorkspaceService {
  readonly #db: PlatformDatabase
  readonly #facts: JobFacts
  constructor(_config: Deployment, db: PlatformDatabase, facts: JobFacts) {
    this.#db = db
    this.#facts = facts
  }

  private ticket(g: NodeGrant, t: Ticket, live: boolean) {
    const row = this.#db.get(
      'wsTicket',
      ...scope(g),
      t.runId,
      t.instanceId,
      t.jobId,
      t.attempt,
      t.jobEpoch,
      t.leaseId,
      t.instanceEpoch,
      t.instanceLeaseId,
      g.nodeId,
      g.nodeId,
      g.nodeId,
    )
    check(row)
    if (live) {
      const now = Date.now(),
        u = owner(g, row)
      check(
        row.job_end === null &&
          row.instance_end === null &&
          Number(row.job_beat) <= now &&
          Number(row.job_expiry) > now &&
          Number(row.instance_beat) <= now &&
          Number(row.instance_expiry) > now &&
          row.boot_epoch === row.current_boot &&
          row.node_state === 'ready' &&
          row.current_attempt === t.attempt &&
          row.closed_ms === null &&
          row.stop_requested === 0 &&
          row.conversation_state === 'open' &&
          row.current_round === row.round_no &&
          row.auth_rev === row.bound_auth &&
          g.suiteIds.includes(String(row.suite_id)),
      )
      const allowed = this.#db.get('authorized', ...scope(g), u.actor, hash(g.tenant, u.actor))
      requireThat(
        allowed?.access_rev === row.auth_rev && !this.#db.get('dirStale', g.tenant, u.actor, now),
        'FORBIDDEN',
      )
    }
    return row
  }

  private checkpoint(g: NodeGrant, row: Row, workspace: string, version: number, published: boolean): Base {
    if (!version) return { copyId: '', baseDigest: '', historyHash: '' }
    const cp = this.#db.get('wsCheckpoint', ...scope(g), workspace, version)
    check(
      cp &&
        cp.node_id === g.nodeId &&
        cp.auth_rev === row.auth_rev &&
        cp.parent_ver === (version === 1 ? null : version - 1) &&
        cp.identity_hash === identity(g, 'snapshot', workspace, String(cp.copy_id)) &&
        cp.location_ref === 'snapshot:' + cp.copy_id &&
        hex(cp.digest) &&
        Number(cp.size_bytes) > 0,
    )
    if (published) check(cp.writer_state === 'revoked' && cp.attempt_state === 'done')
    const data = this.#facts.read(owner(g, row), String(cp.manifest), 'checkpoint.manifest')
    check(hex(data.last) && isDeepStrictEqual(data, manifest(cp.digest, data.last, workspace, version - 1)))
    check(
      cp.commit_key ===
        proof(
          String(cp.run_id),
          String(cp.instance_id),
          'save',
          String(cp.request_hash),
          cp.digest,
          String(cp.size_bytes),
          data.last,
        ),
    )
    return { copyId: String(cp.copy_id), baseDigest: cp.digest, historyHash: data.last }
  }

  private request(
    g: NodeGrant,
    t: Ticket,
    row: Row,
    workspace: string,
    epoch: number,
    working: string,
    mount: string,
    version: number,
    data: Row,
  ): Mount {
    const { copyId, baseDigest, historyHash, candidateId, revision } = data
    check(
      typeof copyId === 'string' &&
        typeof candidateId === 'string' &&
        typeof baseDigest === 'string' &&
        typeof historyHash === 'string' &&
        typeof revision === 'string',
    )
    const requestHash = hash(
      'workspace-v1',
      ...scope(g),
      g.nodeId,
      String(row.boot_epoch),
      String(row.owner_id),
      String(row.session_id),
      String(row.binding_hash),
      String(row.auth_rev),
      t.jobId,
      String(t.attempt),
      t.runId,
      t.instanceId,
      t.leaseId,
      t.instanceLeaseId,
      String(t.jobEpoch),
      String(t.instanceEpoch),
      workspace,
      String(epoch),
      revision,
      working,
      mount,
      String(version),
      copyId,
      baseDigest,
      historyHash,
      candidateId,
    )
    return {
      workspaceId: workspace,
      mountId: mount,
      copyId,
      candidateId,
      writerEpoch: epoch,
      baseVersion: version,
      baseDigest,
      historyHash,
      requestHash,
    }
  }

  reserve(g: NodeGrant, t: Ticket): Mount {
    const row = this.ticket(g, t, true),
      db = this.#db,
      now = Date.now(),
      session = String(row.session_id),
      u = owner(g, row)
    check(row.run_state === 'creating' && row.instance_state === 'creating')
    let root = db.get('wsRoot', ...scope(g), session)
    if (!root) {
      db.run('wsNew', ...scope(g), randomUUID(), session, u.actor, now, now)
      root = db.get('wsRoot', ...scope(g), session)
    }
    check(
      root && root.owner_id === u.actor && ['new', 'open'].includes(String(root.state)) && root.writers === 0,
    )
    const workspace = String(root.workspace_id),
      epoch = Number(root.writer_epoch) + 1,
      version = Number(root.checkpoint_ver ?? 0)
    const revision = Number(root.rev)
    check(
      (!version || root.usable === 1) &&
        version === Number(root.latest ?? 0) &&
        root.versions === version &&
        db.get('wsPrior', ...scope(g), session, Number(row.round_no))?.successes === version,
    )
    const base = this.checkpoint(g, row, workspace, version, true)
    const data = { ...base, candidateId: randomUUID(), revision: String(revision + 1) }
    const mount = this.#facts.put(u, 'workspace.mount', data),
      working = randomUUID()
    const plan = this.request(g, t, row, workspace, epoch, working, mount, version, data)
    check(db.run('wsReserve', now, ...scope(g), workspace, u.actor, epoch - 1, revision) === 1)
    db.run(
      'wsWorking',
      ...scope(g),
      working,
      workspace,
      identity(g, 'working', workspace, working),
      'private:' + working,
      now,
      now,
    )
    db.run(
      'wsMount',
      ...scope(g),
      mount,
      t.instanceId,
      workspace,
      working,
      version || null,
      'private',
      plan.requestHash,
      now,
      now,
    )
    db.run(
      'wsGrant',
      ...scope(g),
      workspace,
      epoch,
      mount,
      t.jobId,
      t.attempt,
      t.jobEpoch,
      t.instanceId,
      t.instanceEpoch,
      now,
      now,
    )
    return plan
  }

  // Read the original encrypted request, even after cleanup or a later writer epoch.
  private original(g: NodeGrant, t: Ticket, live: boolean) {
    const row = this.ticket(g, t, live)
    const q = this.#db.get(
      'wsPlan',
      ...scope(g),
      t.instanceId,
      t.jobId,
      t.attempt,
      t.jobEpoch,
      t.instanceEpoch,
    )
    check(q && q.session_id === row.session_id && q.owner_id === row.owner_id)
    const data = this.#facts.read(owner(g, row), String(q.mount_id), 'workspace.mount')
    const m = this.request(
      g,
      t,
      row,
      String(q.workspace_id),
      Number(q.writer_epoch),
      String(q.copy_id),
      String(q.mount_id),
      Number(q.source_ver ?? 0),
      data,
    )
    check(q.request_hash === m.requestHash)
    if (live)
      check(
        q.workspace_state === 'open' &&
          String(q.workspace_rev) === data.revision &&
          q.current_writer === m.writerEpoch &&
          q.ended_ms === null &&
          q.location_ref === 'private:' + q.copy_id &&
          q.identity_hash === identity(g, 'working', m.workspaceId, String(q.copy_id)),
      )
    return { m, row, q }
  }
  plan(g: NodeGrant, t: Ticket): Mount {
    return this.original(g, t, false).m
  }

  private recheck(g: NodeGrant, row: Row, m: Mount, pending: boolean) {
    const root = this.#db.get('wsRoot', ...scope(g), String(row.session_id))
    const expected = m.baseVersion + (pending ? 1 : 0)
    check(
      root &&
        root.workspace_id === m.workspaceId &&
        root.writer_epoch === m.writerEpoch &&
        root.writers === 1 &&
        Number(root.checkpoint_ver ?? 0) === expected &&
        Number(root.latest ?? 0) === expected &&
        root.versions === expected &&
        (!expected || root.usable === (pending ? 0 : 1)),
    )
    const base = this.checkpoint(g, row, m.workspaceId, m.baseVersion, true)
    check(base.copyId === m.copyId && base.historyHash === m.historyHash && base.baseDigest === m.baseDigest)
  }

  activate(g: NodeGrant, t: Ticket, echo: Mount, mountProof: string) {
    const { m, q, row } = this.original(g, t, true),
      db = this.#db,
      now = Date.now()
    this.recheck(g, row, m, false)
    check(
      row.instance_state === 'active' &&
        q.writer_state === 'reserved' &&
        q.mount_state === 'prepared' &&
        q.working_state === 'reserved' &&
        isDeepStrictEqual(echo, m) &&
        mountProof === proof(t.runId, t.instanceId, 'mount', m.requestHash, m.baseDigest, m.historyHash),
    )
    check(db.run('wsAttach', mountProof, now, ...scope(g), m.mountId, m.requestHash) === 1)
    check(db.run('wsFence', mountProof, now, ...scope(g), m.workspaceId, m.writerEpoch) === 1)
    check(db.run('wsBegin', now, ...scope(g), String(q.copy_id)) === 1)
    db.run(
      'wsRestored',
      ...scope(g),
      randomUUID(),
      m.mountId,
      m.workspaceId,
      m.baseVersion || null,
      Number(row.auth_rev),
      m.historyHash || null,
      mountProof,
      now,
    )
  }

  version(g: NodeGrant, t: Ticket): number {
    this.ticket(g, t, false)
    return Number(this.#db.get('wsVersion', ...scope(g), t.runId)?.checkpoint_ver ?? 0)
  }

  private fence(g: NodeGrant, t: Ticket, q: Row, m: Mount, row: Row) {
    const expected = proof(t.runId, t.instanceId, 'mount', m.requestHash, m.baseDigest, m.historyHash)
    check(
      q.writer_state === 'active' &&
        q.mount_state === 'attached' &&
        q.working_state === 'writing' &&
        q.fence_ref === expected &&
        q.proof_ref === expected &&
        this.#db.get(
          'wsProof',
          ...scope(g),
          m.mountId,
          m.workspaceId,
          m.baseVersion || null,
          Number(row.auth_rev),
          m.historyHash || null,
          expected,
        ),
    )
  }

  verify(g: NodeGrant, t: Ticket) {
    const { m, row, q } = this.original(g, t, true)
    const saved = row.save_state === 'committed'
    this.recheck(g, row, m, saved)
    this.fence(g, t, q, m, row)
    if (saved) {
      const cp = this.checkpoint(g, row, m.workspaceId, m.baseVersion + 1, false)
      const committed = this.#db.get('wsVersion', ...scope(g), t.runId)
      check(
        cp.copyId === m.candidateId &&
          committed?.commit_key === row.save_ref &&
          committed?.checkpoint_ver === m.baseVersion + 1,
      )
    }
  }

  save(g: NodeGrant, t: Ticket, data: Save): number {
    const { m, row, q } = this.original(g, t, true),
      db = this.#db,
      now = Date.now()
    check(
      row.attempt_state === 'finalizing' &&
        row.run_state === 'finalizing' &&
        row.instance_state === 'finalizing' &&
        row.save_state === 'pending' &&
        hex(data.digest) &&
        hex(data.historyHash) &&
        Number.isSafeInteger(data.sizeBytes) &&
        data.sizeBytes > 0 &&
        data.saveProof ===
          proof(
            t.runId,
            t.instanceId,
            'save',
            m.requestHash,
            data.digest,
            String(data.sizeBytes),
            data.historyHash,
          ),
    )
    this.recheck(g, row, m, false)
    this.fence(g, t, q, m, row)
    const version = m.baseVersion + 1,
      workspace = m.workspaceId,
      copy = m.candidateId
    const key = this.#facts.put(
      owner(g, row),
      'checkpoint.manifest',
      manifest(data.digest, data.historyHash, workspace, m.baseVersion),
    )
    const digest = db.get('cvRead', ...scope(g), key, 'checkpoint.manifest')?.digest
    check(hex(digest) && !db.get('wsVersion', ...scope(g), t.runId))
    db.run(
      'wsSnapshot',
      ...scope(g),
      copy,
      workspace,
      identity(g, 'snapshot', workspace, copy),
      'snapshot:' + copy,
      data.sizeBytes,
      data.digest,
      now,
      now,
    )
    db.run(
      'wsCommit',
      ...scope(g),
      workspace,
      version,
      m.baseVersion || null,
      copy,
      m.writerEpoch,
      t.runId,
      Number(row.auth_rev),
      digest,
      key,
      data.saveProof,
      now,
    )
    check(db.run('wsPendingHead', ...scope(g), workspace, version, now, now, m.baseVersion) === 1)
    return version
  }

  release(g: NodeGrant, t: Ticket, proofs: Cleanup, abort: boolean) {
    const { m, row, q } = this.original(g, t, !abort),
      db = this.#db,
      now = Date.now()
    check(
      q.current_writer === m.writerEpoch &&
        q.ended_ms === null &&
        proofs.stopProof === proof(t.runId, t.instanceId, 'stop', m.requestHash) &&
        proofs.detachProof === proof(t.runId, t.instanceId, 'detach', m.requestHash) &&
        proofs.cleanupProof === proof(t.runId, t.instanceId, 'cleanup', m.requestHash),
    )
    if (!abort) {
      this.recheck(g, row, m, true)
      this.fence(g, t, q, m, row)
      const version = m.baseVersion + 1
      const cp = this.checkpoint(g, row, m.workspaceId, version, false)
      check(cp.copyId === m.candidateId && row.save_state === 'committed' && this.version(g, t) === version)
      check(db.run('wsPublish', now, ...scope(g), m.workspaceId, version) === 1)
    }
    // A failed, already saved version remains unusable. Never roll the pointer backwards.
    check(db.run('wsRevoke', now, now, ...scope(g), m.workspaceId, m.writerEpoch) === 1)
    check(db.run('wsDetach', proofs.detachProof, now, ...scope(g), m.mountId) === 1)
    check(db.run('wsEraseWorking', proofs.cleanupProof, now, ...scope(g), String(q.copy_id)) === 1)
  }
}
