import type { Views } from '../core/public.ts'
import {
  Database,
  Failure,
  amount,
  asObject,
  changed,
  choice,
  conflict,
  found,
  hash,
  id,
  only,
  positive,
  revision,
  shape,
  space,
  type Db03Actor,
  type Json,
  type Routes,
} from '../core/public.ts'
import { Isolation } from './isolation.ts'
import { Leases } from './leases.ts'
import { Turns } from './turns.ts'
import { Workspace } from './workspace.ts'
import { RuntimeService, engine, provider, type RuntimeJobs, type RuntimeSelection } from './service.ts'
export type { RuntimeJobs, RuntimeSelection } from './service.ts'

const suites = ['E1', 'E2', 'E3', 'E4']
const actions = ['catalog', 'configure', 'check', 'publish', 'withdraw', 'bind', 'inspect']

export class Db03Runtime extends RuntimeService {
  static readonly NODE_OPERATIONS: ReadonlySet<string> = new Set([
    'claim',
    'status',
    'renew',
    'observe',
    'connect',
    'mount',
    'context',
    'generate',
    'freeze',
    'save',
    'release',
    'abort',
    'handback',
    'reclaim',
    'cleanup',
  ])
  static readonly ROUTES: Routes = {
    runtime: [...actions, ...Db03Runtime.NODE_OPERATIONS, 'enqueue'],
    environments: actions,
  }

  private readonly leases = new Leases(this)
  private readonly isolation = new Isolation(this)
  private readonly turns = new Turns(this, this.leases)
  private readonly workspace = new Workspace(this, this.leases, this.turns)

  attach(service: RuntimeJobs) {
    if (this.jobs || !service) throw Failure.invalid()
    this.jobs = service
  }

  handle(a: Db03Actor, operation: string, input: Json): object | Promise<object> {
    const s = space(a),
      op = operation.slice(operation.indexOf('.') + 1)
    if (Db03Runtime.NODE_OPERATIONS.has(op) !== a.node) throw Failure.forbidden()
    const action = 'runtime.' + op
    if (a.node) return this.node(a, op, input)
    if (op === 'catalog' || op === 'inspect') {
      if (op === 'catalog') shape(input)
      else only(input, 'jobId')
      return this.db.transaction(() => {
        this.access.require(a, action)
        if (op === 'inspect') {
          if ('jobId' in input) return this.turns.inspect(a, input)
          return {
            resources: this.db.runtime.runtimeResources({ tenantId: a.tenant, spaceId: s }),
            workspaces: this.db.runtime.runtimeDisks({ tenantId: a.tenant, spaceId: s }),
          }
        }
        return {
          rehearsal: this.access.rehearsal(),
          suites: suites.map((suite) => this.describe(a, suite)),
          bindings: this.db.runtime
            .runtimeBindings({ tenantId: a.tenant, spaceId: s, expiresMs: Date.now() })
            .filter((row) => this.published(row))
            .map((row) => ({
              environmentId: row.environmentId,
              suiteId: row.suiteId,
              revision: row.revision,
              ...(row.sequence > 1 ? { sequence: row.sequence, checkNo: row.check_no } : {}),
            })),
        }
      })
    }
    if (op === 'enqueue' && 'lookupOnly' in input) throw Failure.invalid()
    return this.access.resourceCommand(a, action, input, () => this.configure(a, op, input))
  }

  private latest(a: Db03Actor, suite: string) {
    return this.db.runtime.runtimeLatest({ tenantId: a.tenant, spaceId: space(a), suiteId: suite })
  }

  private describe(a: Db03Actor, suite: string) {
    const row = this.latest(a, suite)
    const evidence = !row
      ? 'unverified'
      : row.action === 'withdraw'
        ? 'withdrawn'
        : row.expires_ms <= Date.now()
          ? 'expired'
          : this.simulated(row)
            ? 'simulated'
            : 'unverified'
    const allowed = !!row && this.published(row)
    const recheck = row ? this.phase(a, row) : 'none'
    const reason = allowed
      ? ''
      : evidence === 'withdrawn' || evidence === 'expired'
        ? '已撤回或过期，请重新配置和验证新版本'
        : provider(suite) === 'aliyun'
          ? '尚未实联，需获准后完成云端运行及销毁恢复验证'
          : this.access.rehearsal()
            ? '请先配置并发布本地演练套件'
            : '需核验双节点 Fast 运行与销毁恢复证据'
    return {
      suiteId: suite,
      provider: provider(suite),
      engine: engine(suite),
      revision: row?.revision ?? 0,
      timeoutSeconds: row?.timeout_seconds ?? 1200,
      saveReserveSeconds: row?.reserve_seconds ?? 60,
      idleDestroySeconds: row?.idle_seconds ?? 0,
      evidence,
      published: allowed,
      canBind: allowed,
      sequence: row?.sequence ?? 0,
      checkNo: row?.check_no ?? 0,
      expiresAt: row?.expires_ms ?? 0,
      recheck,
      reason:
        (
          {
            create: '请发起本地演练，核验保存和销毁。',
            running: '演练已排队或正在运行，请等节点收尾后刷新。',
            restore: '首轮已销毁，请发起跨节点恢复演练。',
            ready: '跨节点恢复已验证。可重发同一修订，原绑定不恢复。',
            blocked: '证明已失效，请重新配置并核对运行环境。',
          } as Record<string, string>
        )[recheck] ?? reason,
    }
  }

  private probe(a: Db03Actor, row: Views['RuntimeLatestView']) {
    return this.db.runtime.runtimeProbe({
      tenantId: a.tenant,
      spaceId: space(a),
      suiteId: row.suite_id,
      revision: row.revision,
      checkNo: row.check_no,
      sequence: row.sequence,
    })
  }

  private phase(a: Db03Actor, row: Views['RuntimeLatestView']) {
    if (!this.access.rehearsal() || row.provider !== 'fast' || row.action !== 'withdraw') return 'none'
    if (!this.simulated(row, 0)) return 'blocked'
    const probe = this.probe(a, row)
    if (!probe || row.expires_ms <= Date.now()) return 'create'
    if (probe.phase === 'restore' && a.actor !== probe.inspector) return 'blocked'
    return probe.phase
  }

  private pin(row: Views['RuntimeLatestView'], input: Json) {
    const pinned = 'expectedSequence' in input || 'expectedCheck' in input
    if (!pinned && row.check_no === 1 && row.sequence <= 1) return
    if (
      !pinned ||
      input.expectedSequence !== row.sequence ||
      positive(input, 'expectedCheck') !== row.check_no
    )
      throw conflict()
  }

  private check(a: Db03Actor, row: Views['RuntimeLatestView'], input: Json, now: number) {
    shape(input, 'requestId', 'suiteId', 'expectedRevision', 'expectedSequence', 'expectedCheck', 'phase')
    this.pin(row, input)
    const t = a.tenant,
      s = space(a),
      suite = row.suite_id,
      version = row.revision,
      sequence = row.sequence
    let checkNo = row.check_no
    const phase = choice(input, 'phase', 'create', 'restore')
    if (row.provider !== 'fast' || !this.simulated(row, 0)) throw new Failure(409, 'UNVERIFIED_SUITE')
    if (this.phase(a, row) !== phase || this.latest(a, suite)?.revision !== version) throw conflict()
    const jobId = Database.id(),
      first = phase === 'create'
    const session = first ? jobId : found(this.probe(a, row)).first_job
    if (first) {
      const expires = now + 86400000
      checkNo++
      changed(
        this.db.runtime.runtimeProof({
          tenantId: t,
          spaceId: s,
          suiteId: suite,
          revision: version,
          evidence: 'simulated',
          proofHash: this.proof(row.scope_hash, expires, checkNo),
          expiresMs: expires,
          checkNo,
        }),
      )
      row = found(
        this.db.runtime.runtimeSuite({ tenantId: t, spaceId: s, suiteId: suite, revision: version }),
      )
    }
    this.queue(a, jobId, session, null, row)
    this.turns.sample(a, jobId, { question: phase, privateNote: first ? 'stock=8' : 'stock=6' })
    if (first)
      changed(
        this.db.runtime.runtimeStartProbe({
          tenantId: t,
          spaceId: s,
          suiteId: suite,
          revision: version,
          checkNo,
          sequence,
          inspector: a.actor,
          firstJob: jobId,
        }),
      )
    else
      changed(
        this.db.runtime.runtimeContinueProbe({
          secondJob: jobId,
          tenantId: t,
          spaceId: s,
          suiteId: suite,
          revision: version,
          checkNo,
          sequence,
          inspector: a.actor,
        }),
      )
    return { suiteId: suite, revision: version, checkNo, sequence, jobId, phase }
  }

  private configure(a: Db03Actor, op: string, input: Json): object {
    const t = a.tenant,
      s = space(a),
      suite = choice(input, 'suiteId', ...suites),
      now = Date.now()
    if (op === 'configure') {
      shape(
        input,
        'requestId',
        'suiteId',
        'expectedRevision',
        'timeoutSeconds',
        'saveReserveSeconds',
        'idleDestroySeconds',
      )
      const version = revision(input, this.latest(a, suite)?.revision ?? 0)
      const timeout = positive(input, 'timeoutSeconds'),
        reserve = positive(input, 'saveReserveSeconds'),
        idle = amount(input, 'idleDestroySeconds')
      if (
        timeout > 86400 ||
        reserve >= timeout ||
        idle > 86400 ||
        (provider(suite) === 'fast' && (timeout < 60 || idle !== 0))
      )
        throw Failure.invalid()
      const scope = this.scope(t, s, suite, version, timeout, reserve, idle)
      if (!scope) throw new Failure(409, 'UNVERIFIED_SUITE')
      const expires = now + 86400000
      this.db.runtime.runtimeTemplate({
        tenantId: t,
        templateId: suite,
        provider: provider(suite),
        engine: engine(suite),
      })
      changed(
        this.db.runtime.runtimeConfigure({
          tenantId: t,
          spaceId: s,
          suiteId: suite,
          revision: version,
          scopeHash: scope,
          timeoutSeconds: timeout,
          reserveSeconds: reserve,
          idleSeconds: idle,
        }),
      )
      changed(
        this.db.runtime.runtimeProof({
          tenantId: t,
          spaceId: s,
          suiteId: suite,
          revision: version,
          evidence: this.access.rehearsal() ? 'simulated' : 'unverified',
          proofHash: this.proof(scope, expires, 1),
          expiresMs: expires,
          checkNo: 1,
        }),
      )
      return this.describe(a, suite)
    }
    const version = positive(input, 'expectedRevision')
    const row = found(
      this.db.runtime.runtimeSuite({ tenantId: t, spaceId: s, suiteId: suite, revision: version }),
    )
    if (op === 'check') return this.check(a, row, input, now)
    if (op === 'enqueue') {
      only(input, 'requestId', 'suiteId', 'expectedRevision', 'sessionId', 'question', 'privateNote')
      if (!this.simulated(row) || row.action === 'withdraw') throw Failure.forbidden()
      const job = Database.id()
      this.queue(a, job, id(input, 'sessionId'), null, row)
      this.turns.sample(a, job, input)
      return { jobId: job, state: 'queued' }
    }
    if (op === 'bind') {
      only(
        input,
        'requestId',
        'suiteId',
        'expectedRevision',
        'environmentId',
        'expectedSequence',
        'expectedCheck',
      )
      this.pin(row, input)
      if (!this.published(row)) throw new Failure(409, 'SUITE_NOT_PUBLISHED')
      const environment = id(input, 'environmentId')
      changed(
        this.db.runtime.runtimeBind({
          tenantId: t,
          spaceId: s,
          environmentId: environment,
          suiteId: suite,
          revision: version,
          releaseSequence: row.sequence,
        }),
      )
      changed(
        this.db.runtime.runtimeGrant({
          tenantId: t,
          spaceId: s,
          environmentId: environment,
          authorId: a.actor,
          grantedMs: now,
        }),
      )
      this.db.runtime.runtimeDefault({ tenantId: t, spaceId: s, environmentId: environment })
      return { environmentId: environment, suiteId: suite, revision: version }
    }
    only(input, 'requestId', 'suiteId', 'expectedRevision', 'expectedSequence', 'expectedCheck')
    this.pin(row, input)
    if (op === 'publish') {
      if (!this.simulated(row) || row.provider !== 'fast') throw new Failure(409, 'UNVERIFIED_SUITE')
      if (row.action === 'publish' || this.latest(a, suite)?.revision !== version) throw conflict()
      if (row.sequence !== 0 && this.phase(a, row) !== 'ready') throw new Failure(409, 'UNVERIFIED_SUITE')
    } else if (op !== 'withdraw' || row.action === 'withdraw') throw conflict()
    const seq = row.sequence + 1
    changed(
      this.db.runtime.runtimeDecide({
        tenantId: t,
        spaceId: s,
        suiteId: suite,
        revision: version,
        sequence: seq,
        action: op,
        actorId: a.actor,
        atMs: now,
        checkNo: row.check_no,
      }),
    )
    if (op === 'publish')
      changed(
        this.db.runtime.runtimeAllow({
          tenantId: t,
          spaceId: s,
          suiteId: suite,
          revision: version,
          sequence: seq,
        }),
      )
    else this.db.runtime.runtimeDisallow({ tenantId: t, spaceId: s, suiteId: suite, revision: version })
    return { suiteId: suite, revision: version, sequence: seq, published: op === 'publish' }
  }

  private environment(a: Db03Actor, key: string) {
    this.access.member(a, space(a))
    const suite = found(
      this.db.runtime.runtimeEnvironment({ tenantId: a.tenant, spaceId: space(a), environmentId: key }),
    )
    if (!this.published(suite)) throw new Failure(409, 'SUITE_NOT_PUBLISHED')
    return suite
  }

  requireEnvironment(a: Db03Actor, environment: string) {
    return this.environment(a, environment).revision
  }

  isolated(a: Db03Actor, origin: string, environment: string, purpose: string, agent?: string) {
    if (!this.db.inTransaction() || !this.access.rehearsal() || a.node) throw Failure.forbidden()
    return this.isolation.open(a, space(a), origin, environment, purpose, this.environment(a, environment), {
      agent,
    })
  }

  releaseIsolated(a: Db03Actor, run: string, success: boolean) {
    if (!this.db.inTransaction() || !this.access.rehearsal() || a.node) throw Failure.forbidden()
    this.isolation.close(a, run, success)
  }

  cancel(tenant: string, job: string) {
    if (!this.db.inTransaction()) throw Failure.unavailable()
    if (this.db.runtime.runtimeCancelJob({ tenantId: tenant, jobId: job }) !== 1)
      throw new Failure(409, 'RUNTIME_CLEANUP_REQUIRED')
  }

  private selectedEnvironment(a: Db03Actor, selected: RuntimeSelection) {
    if (!this.db.inTransaction() || a.tenant !== selected.executor.tenant || a.node) throw Failure.forbidden()
    const suite = this.environment(selected.executor, selected.release.environment_id)
    if (suite.revision !== selected.release.environment_rev) throw Failure.forbidden()
    return suite
  }

  isolateDelegate(a: Db03Actor, selected: RuntimeSelection, origin: string, jobId: string) {
    const suite = this.selectedEnvironment(a, selected)
    return this.isolation.open(
      a,
      space(selected.executor),
      origin,
      selected.release.environment_id,
      'delegate',
      suite,
      { basisId: selected.id, jobId },
    )
  }

  enqueue(a: Db03Actor, selection: RuntimeSelection, execution: string, session: string, notBeforeMs = 0) {
    if (!this.jobs || !this.db.inTransaction()) throw Failure.unavailable()
    this.queue(
      a,
      execution,
      session,
      selection.release.environment_id,
      this.selectedEnvironment(a, selection),
      notBeforeMs,
    )
  }

  private queue(
    a: Db03Actor,
    job: string,
    session: string,
    environment: string | null,
    suite: Views['RuntimeLatestView'],
    notBeforeMs = 0,
  ) {
    if (!Number.isSafeInteger(notBeforeMs) || notBeforeMs < 0) throw Failure.invalid()
    const t = a.tenant,
      s = suite.space_id,
      synthetic = environment == null ? 1 : 0
    const membership = a.space == null ? a.identityEpoch : this.access.member(a, a.space)
    const scope = hash(
      suite.scope_hash,
      String(suite.check_no),
      a.actor,
      a.space ?? '',
      session,
      String(environment),
      String(membership),
      String(a.identityEpoch),
      String(synthetic),
    )
    const disk = this.db.runtime.runtimeWorkspace({
      tenantId: t,
      spaceId: s,
      ownerId: a.actor,
      sessionId: session,
      synthetic,
    })
    const workspace = disk?.workspace_id ?? Database.id()
    if (!disk)
      changed(
        this.db.runtime.runtimeNewWorkspace({
          tenantId: t,
          spaceId: s,
          workspaceId: workspace,
          ownerId: a.actor,
          sessionId: session,
          suiteId: suite.suite_id,
          revision: suite.revision,
          synthetic,
          scopeHash: scope,
          checkNo: suite.check_no,
        }),
      )
    else if (scope !== disk.scope_hash) throw new Failure(409, 'WORKSPACE_SCOPE_CHANGED')
    const prior = this.db.runtime.runtimeJob({ tenantId: t, spaceId: s, jobId: job })
    if (prior) {
      if (workspace !== prior.workspace_id || prior.not_before_ms !== notBeforeMs)
        throw new Failure(409, 'SUBMISSION_CONFLICT')
      return
    }
    if (disk && ['gap', 'pending'].includes(disk.checkpoint_state))
      throw new Failure(409, 'WORKSPACE_RECOVERY_REQUIRED')
    changed(
      this.db.runtime.runtimeEnqueue({
        tenantId: t,
        spaceId: s,
        jobId: job,
        workspaceId: workspace,
        identityEpoch: a.identityEpoch,
        membershipEpoch: membership,
        environmentId: environment,
        consumerSpace: a.space,
        createdMs: Date.now(),
        notBeforeMs,
      }),
    )
  }

  private async node(a: Db03Actor, op: string, input: Json): Promise<object> {
    if (!this.access.rehearsal()) throw Failure.forbidden()
    const action = 'runtime.' + op
    if (op === 'status' && 'sweep' in input) {
      return this.db.transaction(() => {
        this.access.require(a, action)
        this.access.require(a, 'runtime.cleanup')
        this.access.require(a, 'runtime.reclaim')
        return this.leases.sweep(a, input)
      })
    }
    if (op === 'status' && 'cleanupRequest' in input) {
      return this.db.transaction(() => {
        this.access.require(a, action)
        this.access.require(a, 'runtime.cleanup')
        return this.leases.cleanupStatus(a, input)
      })
    }
    if (op === 'status' && 'runId' in input) {
      const original = 'claim' in input
      if (original) {
        shape(input, 'runId', 'instanceId', 'claim')
        const claim = asObject(input.claim)
        only(claim, 'requestId', 'provider', 'jobId')
        const receipt = this.access.command<Json>(a, 'runtime.claim', claim, () => {
          throw Failure.invisible()
        })
        if (!receipt.ticket) throw Failure.invisible()
        const ticket = asObject(receipt.ticket)
        if (id(input, 'runId') !== ticket.runId || id(input, 'instanceId') !== ticket.instanceId)
          throw Failure.invisible()
      } else shape(input, 'runId', 'instanceId')
      return this.db.transaction(() => {
        this.access.require(a, action)
        const r = found(
          this.db.runtime.runtimeActive({ tenantId: a.tenant, spaceId: space(a), runId: id(input, 'runId') }),
        )
        if ((!original && a.actor !== r.node_id) || id(input, 'instanceId') !== r.instance_id)
          throw Failure.invisible()
        const closed = (['job_end', 'instance_end', 'writer_end', 'ended_ms'] as const).every(
          (key) => r[key] != null,
        )
        return { state: closed ? r.state : 'pending' }
      })
    }
    if (this.jobs && !['reclaim', 'release', 'cleanup', 'abort', 'observe'].includes(op))
      await this.leases.refresh(a, op, input)
    if (op === 'generate') return this.turns.generate(a, input)
    if (op === 'status' || op === 'context') {
      shape(input, 'ticket')
      return this.db.transaction(() => {
        this.access.require(a, action)
        const r = this.leases.ticket(a, input, op === 'status', false)
        if (op === 'context') return this.turns.context(a, r)
        return {
          state: r.state,
          version: r.version,
          jobExpiresAt: r.job_until,
          instanceExpiresAt: r.instance_until,
        }
      })
    }
    return this.access.command(a, action, input, () => {
      if (op === 'claim') return this.leases.claim(a, input)
      if (op === 'cleanup') return this.leases.cleanup(a, input)
      if (op === 'reclaim') return this.leases.reclaim(a, input)
      const r = this.leases.ticket(a, input, false, ['abort', 'release', 'observe'].includes(op))
      switch (op) {
        case 'renew':
          return this.leases.renew(r, input)
        case 'observe':
          return this.leases.observe(a, r, input)
        case 'abort':
          return this.leases.abort(a, r, input)
        case 'connect':
          return this.workspace.connect(a, r, input)
        case 'mount':
          return this.workspace.mount(a, r, input)
        case 'freeze':
          return this.turns.freeze(a, r, input)
        case 'save':
          return this.workspace.save(a, r, input)
        case 'handback':
          return this.workspace.handback(a, r, input)
        case 'release':
          return this.workspace.release(a, r, input)
        default:
          throw Failure.invisible()
      }
    })
  }
}
