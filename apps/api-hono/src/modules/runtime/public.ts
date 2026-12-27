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
  type Row,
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
            resources: this.db.all('runtime.resources', a.tenant, s).map((r) => r.fields),
            workspaces: this.db.all('runtime.disks', a.tenant, s).map((r) => r.fields),
          }
        }
        return {
          rehearsal: this.access.rehearsal(),
          suites: suites.map((suite) => this.describe(a, suite)),
          bindings: this.db
            .all('runtime.bindings', a.tenant, s, Date.now())
            .filter((row) => this.published(row))
            .map((row) => ({
              environmentId: row.text('environmentId'),
              suiteId: row.text('suiteId'),
              revision: row.number('revision'),
              ...(row.number('sequence') > 1
                ? { sequence: row.number('sequence'), checkNo: row.number('check_no') }
                : {}),
            })),
        }
      })
    }
    return this.access.command(a, action, input, () => this.configure(a, op, input))
  }

  private latest(a: Db03Actor, suite: string) {
    return this.db.one('runtime.latest', a.tenant, a.space, suite)
  }

  private describe(a: Db03Actor, suite: string) {
    const row = this.latest(a, suite)
    const evidence = !row
      ? 'unverified'
      : row.fields.action === 'withdraw'
        ? 'withdrawn'
        : row.number('expires_ms') <= Date.now()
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
      revision: row?.number('revision') ?? 0,
      timeoutSeconds: row?.number('timeout_seconds') ?? 1200,
      saveReserveSeconds: row?.number('reserve_seconds') ?? 60,
      idleDestroySeconds: row?.number('idle_seconds') ?? 0,
      evidence,
      published: allowed,
      canBind: allowed,
      sequence: row?.number('sequence') ?? 0,
      checkNo: row?.number('check_no') ?? 0,
      expiresAt: row?.number('expires_ms') ?? 0,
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

  private probe(a: Db03Actor, row: Row) {
    return this.db.one(
      'runtime.probe',
      a.tenant,
      a.space,
      row.text('suite_id'),
      row.number('revision'),
      row.number('check_no'),
      row.number('sequence'),
    )
  }

  private phase(a: Db03Actor, row: Row) {
    if (!this.access.rehearsal() || row.text('provider') !== 'fast' || row.fields.action !== 'withdraw')
      return 'none'
    if (!this.simulated(row, 0)) return 'blocked'
    const probe = this.probe(a, row)
    if (!probe || row.number('expires_ms') <= Date.now()) return 'create'
    if (probe.text('phase') === 'restore' && a.actor !== probe.text('inspector')) return 'blocked'
    return probe.text('phase')
  }

  private pin(row: Row, input: Json) {
    const pinned = 'expectedSequence' in input || 'expectedCheck' in input
    if (!pinned && row.number('check_no') === 1 && row.number('sequence') <= 1) return
    if (
      !pinned ||
      input.expectedSequence !== row.number('sequence') ||
      positive(input, 'expectedCheck') !== row.number('check_no')
    )
      throw conflict()
  }

  private check(a: Db03Actor, row: Row, input: Json, now: number) {
    shape(input, 'requestId', 'suiteId', 'expectedRevision', 'expectedSequence', 'expectedCheck', 'phase')
    this.pin(row, input)
    const t = a.tenant,
      s = space(a),
      suite = row.text('suite_id'),
      version = row.number('revision'),
      sequence = row.number('sequence')
    let checkNo = row.number('check_no')
    const phase = choice(input, 'phase', 'create', 'restore')
    if (row.text('provider') !== 'fast' || !this.simulated(row, 0)) throw new Failure(409, 'UNVERIFIED_SUITE')
    if (this.phase(a, row) !== phase || this.latest(a, suite)?.number('revision') !== version)
      throw conflict()
    const jobId = Database.id(),
      first = phase === 'create'
    const session = first ? jobId : found(this.probe(a, row)).text('first_job')
    if (first) {
      const expires = now + 86400000
      checkNo++
      changed(
        this.db.update(
          'runtime.proof',
          t,
          s,
          suite,
          version,
          'simulated',
          this.proof(row.text('scope_hash'), expires, checkNo),
          expires,
          checkNo,
        ),
      )
      row = found(this.db.one('runtime.suite', t, s, suite, version))
    }
    this.queue(a, jobId, session, null, row)
    this.turns.sample(a, jobId, { question: phase, privateNote: first ? 'stock=8' : 'stock=6' })
    if (first)
      changed(this.db.update('runtime.startProbe', t, s, suite, version, checkNo, sequence, a.actor, jobId))
    else
      changed(
        this.db.update('runtime.continueProbe', jobId, t, s, suite, version, checkNo, sequence, a.actor),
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
      const version = revision(input, this.latest(a, suite)?.number('revision') ?? 0)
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
      this.db.update('runtime.template', t, suite, provider(suite), engine(suite))
      changed(this.db.update('runtime.configure', t, s, suite, version, scope, timeout, reserve, idle))
      changed(
        this.db.update(
          'runtime.proof',
          t,
          s,
          suite,
          version,
          this.access.rehearsal() ? 'simulated' : 'unverified',
          this.proof(scope, expires, 1),
          expires,
          1,
        ),
      )
      return this.describe(a, suite)
    }
    const version = positive(input, 'expectedRevision')
    const row = found(this.db.one('runtime.suite', t, s, suite, version))
    if (op === 'check') return this.check(a, row, input, now)
    if (op === 'enqueue') {
      only(input, 'requestId', 'suiteId', 'expectedRevision', 'sessionId', 'question', 'privateNote')
      if (!this.simulated(row) || row.fields.action === 'withdraw') throw Failure.forbidden()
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
      changed(this.db.update('runtime.bind', t, s, environment, suite, version, row.number('sequence')))
      changed(this.db.update('runtime.grant', t, s, environment, a.actor, now))
      this.db.update('runtime.default', t, s, environment)
      return { environmentId: environment, suiteId: suite, revision: version }
    }
    only(input, 'requestId', 'suiteId', 'expectedRevision', 'expectedSequence', 'expectedCheck')
    this.pin(row, input)
    if (op === 'publish') {
      if (!this.simulated(row) || row.text('provider') !== 'fast') throw new Failure(409, 'UNVERIFIED_SUITE')
      if (row.fields.action === 'publish' || this.latest(a, suite)?.number('revision') !== version)
        throw conflict()
      if (row.number('sequence') !== 0 && this.phase(a, row) !== 'ready')
        throw new Failure(409, 'UNVERIFIED_SUITE')
    } else if (op !== 'withdraw' || row.fields.action === 'withdraw') throw conflict()
    const seq = row.number('sequence') + 1
    changed(
      this.db.update('runtime.decide', t, s, suite, version, seq, op, a.actor, now, row.number('check_no')),
    )
    if (op === 'publish') changed(this.db.update('runtime.allow', t, s, suite, version, seq))
    else this.db.update('runtime.disallow', t, s, suite, version)
    return { suiteId: suite, revision: version, sequence: seq, published: op === 'publish' }
  }

  private environment(a: Db03Actor, key: string) {
    this.access.member(a, space(a))
    const suite = found(this.db.one('runtime.environment', a.tenant, a.space, key))
    if (!this.published(suite)) throw new Failure(409, 'SUITE_NOT_PUBLISHED')
    return suite
  }

  requireEnvironment(a: Db03Actor, environment: string) {
    return this.environment(a, environment).number('revision')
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
    if (this.db.update('runtime.cancelJob', tenant, job) !== 1)
      throw new Failure(409, 'RUNTIME_CLEANUP_REQUIRED')
  }

  private selectedEnvironment(a: Db03Actor, selected: RuntimeSelection) {
    if (!this.db.inTransaction() || a.tenant !== selected.executor.tenant || a.node) throw Failure.forbidden()
    const suite = this.environment(selected.executor, selected.release.text('environment_id'))
    if (suite.number('revision') !== selected.release.number('environment_rev')) throw Failure.forbidden()
    return suite
  }

  isolateDelegate(a: Db03Actor, selected: RuntimeSelection, origin: string, jobId: string) {
    const suite = this.selectedEnvironment(a, selected)
    return this.isolation.open(
      a,
      space(selected.executor),
      origin,
      selected.release.text('environment_id'),
      'delegate',
      suite,
      { basisId: selected.id, jobId },
    )
  }

  enqueue(
    a: Db03Actor,
    selection: RuntimeSelection | string,
    execution: string,
    session: string,
    notBeforeMs = 0,
  ) {
    if (!this.jobs || !this.db.inTransaction()) throw Failure.unavailable()
    if (typeof selection === 'string')
      this.queue(a, selection, execution, session, this.environment(a, session), notBeforeMs)
    else
      this.queue(
        a,
        execution,
        session,
        selection.release.text('environment_id'),
        this.selectedEnvironment(a, selection),
        notBeforeMs,
      )
  }

  private queue(
    a: Db03Actor,
    job: string,
    session: string,
    environment: string | null,
    suite: Row,
    notBeforeMs = 0,
  ) {
    if (!Number.isSafeInteger(notBeforeMs) || notBeforeMs < 0) throw Failure.invalid()
    const t = a.tenant,
      s = suite.text('space_id'),
      synthetic = environment == null ? 1 : 0
    const membership = a.space == null ? a.identityEpoch : this.access.member(a, a.space)
    const scope = hash(
      suite.text('scope_hash'),
      String(suite.number('check_no')),
      a.actor,
      a.space ?? '',
      session,
      String(environment),
      String(membership),
      String(a.identityEpoch),
      String(synthetic),
    )
    const disk = this.db.one('runtime.workspace', t, s, a.actor, session, synthetic)
    const workspace = disk?.text('workspace_id') ?? Database.id()
    if (!disk)
      changed(
        this.db.update(
          'runtime.newWorkspace',
          t,
          s,
          workspace,
          a.actor,
          session,
          suite.text('suite_id'),
          suite.number('revision'),
          synthetic,
          scope,
          suite.number('check_no'),
        ),
      )
    else if (scope !== disk.text('scope_hash')) throw new Failure(409, 'WORKSPACE_SCOPE_CHANGED')
    const prior = this.db.one('runtime.job', t, s, job)
    if (prior) {
      if (workspace !== prior.text('workspace_id') || prior.number('not_before_ms') !== notBeforeMs)
        throw new Failure(409, 'SUBMISSION_CONFLICT')
      return
    }
    if (disk && ['gap', 'pending'].includes(disk.text('checkpoint_state')))
      throw new Failure(409, 'WORKSPACE_RECOVERY_REQUIRED')
    changed(
      this.db.update(
        'runtime.enqueue',
        t,
        s,
        job,
        workspace,
        a.identityEpoch,
        membership,
        environment,
        a.space,
        Date.now(),
        notBeforeMs,
      ),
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
        const r = found(this.db.one('runtime.active', a.tenant, a.space, id(input, 'runId')))
        if ((!original && a.actor !== r.text('node_id')) || id(input, 'instanceId') !== r.text('instance_id'))
          throw Failure.invisible()
        const closed = ['job_end', 'instance_end', 'writer_end', 'ended_ms'].every(
          (key) => r.fields[key] != null,
        )
        return { state: closed ? r.text('state') : 'pending' }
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
          state: r.text('state'),
          version: r.number('version'),
          jobExpiresAt: r.number('job_until'),
          instanceExpiresAt: r.number('instance_until'),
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
