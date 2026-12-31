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
  requiredColumn,
  revision,
  shape,
  space,
  type Actor,
  type Json,
  type Routes,
} from '../core/public.ts'
import { Isolation } from './isolation.ts'
import { Leases } from './leases.ts'
import { RuntimeService, engine, provider, type RuntimeJobs, type RuntimeSelection } from './service.ts'
import { RuntimeStore } from './store.generated.ts'
import { Turns } from './turns.ts'
import { Workspace } from './workspace.ts'

const suites = ['E1', 'E2', 'E3', 'E4']
const actions = ['catalog', 'configure', 'check', 'publish', 'withdraw', 'bind', 'inspect']

export class RuntimeControl extends RuntimeService {
  readonly #runtimeStore = new RuntimeStore(this.db)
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
    runtime: [...actions, ...RuntimeControl.NODE_OPERATIONS, 'enqueue'],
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

  handle(a: Actor, operation: string, input: Json): object | Promise<object> {
    const s = space(a),
      op = operation.slice(operation.indexOf('.') + 1)
    if (RuntimeControl.NODE_OPERATIONS.has(op) !== a.node) throw Failure.forbidden()
    const action = 'runtime.' + op
    if (a.node) return this.node(a, op, input)
    if (op === 'catalog' || op === 'inspect') {
      if (op === 'catalog') {
        only(input, 'view')
        if ('view' in input) choice(input, 'view', 'bindings')
      } else only(input, 'jobId')
      return this.db.transaction(() => {
        this.access.require(a, action)
        if (op === 'inspect') {
          if ('jobId' in input) return this.turns.inspect(a, input)
          return {
            resources: this.#runtimeStore.runtimeResources({ tenantId: a.tenant, spaceId: s }),
            workspaces: this.#runtimeStore.runtimeDisks({ tenantId: a.tenant, spaceId: s }),
          }
        }
        return {
          rehearsal: this.access.rehearsal(),
          ...('view' in input ? {} : { suites: suites.map((suite) => this.describe(a, suite)) }),
          bindings: this.#runtimeStore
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

  private latest(a: Actor, suite: string) {
    return this.#runtimeStore.runtimeLatest({ tenantId: a.tenant, spaceId: space(a), suiteId: suite })
  }

  private describe(a: Actor, suite: string) {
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
      recheck: row ? this.phase(a, row) : 'none',
    }
  }

  private probe(a: Actor, row: Views['RuntimeLatestView']) {
    return this.#runtimeStore.runtimeProbe({
      tenantId: a.tenant,
      spaceId: space(a),
      suiteId: row.suite_id,
      revision: row.revision,
      checkNo: row.check_no,
      sequence: row.sequence,
    })
  }

  private phase(a: Actor, row: Views['RuntimeLatestView']) {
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

  private check(a: Actor, row: Views['RuntimeLatestView'], input: Json, now: number) {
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
        this.#runtimeStore.runtimeProof({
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
        this.#runtimeStore.runtimeSuite({ tenantId: t, spaceId: s, suiteId: suite, revision: version }),
      )
    }
    this.queue(a, jobId, session, null, row)
    this.turns.sample(a, jobId, { question: phase, privateNote: first ? 'stock=8' : 'stock=6' })
    if (first)
      changed(
        this.#runtimeStore.runtimeStartProbe({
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
        this.#runtimeStore.runtimeContinueProbe({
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

  private configure(a: Actor, op: string, input: Json): object {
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
      this.#runtimeStore.runtimeTemplate({
        tenantId: t,
        templateId: suite,
        provider: provider(suite),
        engine: engine(suite),
      })
      changed(
        this.#runtimeStore.runtimeConfigure({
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
        this.#runtimeStore.runtimeProof({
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
      this.#runtimeStore.runtimeSuite({ tenantId: t, spaceId: s, suiteId: suite, revision: version }),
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
        this.#runtimeStore.runtimeBind({
          tenantId: t,
          spaceId: s,
          environmentId: environment,
          suiteId: suite,
          revision: version,
          releaseSequence: row.sequence,
        }),
      )
      changed(
        this.#runtimeStore.runtimeGrant({
          tenantId: t,
          spaceId: s,
          environmentId: environment,
          authorId: a.actor,
          grantedMs: now,
        }),
      )
      this.#runtimeStore.runtimeDefault({ tenantId: t, spaceId: s, environmentId: environment })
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
      this.#runtimeStore.runtimeDecide({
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
        this.#runtimeStore.runtimeAllow({
          tenantId: t,
          spaceId: s,
          suiteId: suite,
          revision: version,
          sequence: seq,
        }),
      )
    else this.#runtimeStore.runtimeDisallow({ tenantId: t, spaceId: s, suiteId: suite, revision: version })
    return { suiteId: suite, revision: version, sequence: seq, published: op === 'publish' }
  }

  private environment(a: Actor, key: string) {
    this.access.member(a, space(a))
    const suite = found(
      this.#runtimeStore.runtimeEnvironment({ tenantId: a.tenant, spaceId: space(a), environmentId: key }),
    )
    if (!this.published(suite)) throw new Failure(409, 'SUITE_NOT_PUBLISHED')
    return suite
  }

  requireEnvironment(a: Actor, environment: string) {
    return this.environment(a, environment).revision
  }

  isolated(a: Actor, origin: string, environment: string, purpose: string, agent?: string) {
    if (!this.db.inTransaction() || !this.access.rehearsal() || a.node) throw Failure.forbidden()
    return this.isolation.open(a, space(a), origin, environment, purpose, this.environment(a, environment), {
      agent,
    })
  }

  releaseIsolated(a: Actor, run: string, success: boolean) {
    if (!this.db.inTransaction() || !this.access.rehearsal() || a.node) throw Failure.forbidden()
    this.isolation.close(a, run, success)
  }

  cancel(tenant: string, job: string) {
    if (!this.db.inTransaction()) throw Failure.unavailable()
    if (this.#runtimeStore.runtimeCancelJob({ tenantId: tenant, jobId: job }) !== 1)
      throw new Failure(409, 'RUNTIME_CLEANUP_REQUIRED')
  }

  private selectedEnvironment(a: Actor, selected: RuntimeSelection) {
    if (!this.db.inTransaction() || a.tenant !== selected.executor.tenant || a.node) throw Failure.forbidden()
    const suite = this.environment(selected.executor, selected.release.environment_id)
    if (suite.revision !== selected.release.environment_rev) throw Failure.forbidden()
    return suite
  }

  private isolateDelegate(a: Actor, selected: RuntimeSelection, origin: string, jobId: string) {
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

  enqueue(a: Actor, selection: RuntimeSelection, execution: string, session: string, notBeforeMs = 0) {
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
    a: Actor,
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
    const disk = this.#runtimeStore.runtimeWorkspace({
      tenantId: t,
      spaceId: s,
      ownerId: a.actor,
      sessionId: session,
      synthetic,
    })
    const workspace = disk?.workspace_id ?? Database.id()
    if (!disk)
      changed(
        this.#runtimeStore.runtimeNewWorkspace({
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
    const prior = this.#runtimeStore.runtimeJob({ tenantId: t, spaceId: s, jobId: job })
    if (prior) {
      if (workspace !== prior.workspace_id || prior.not_before_ms !== notBeforeMs)
        throw new Failure(409, 'SUBMISSION_CONFLICT')
      return
    }
    if (disk && ['gap', 'pending'].includes(disk.checkpoint_state))
      throw new Failure(409, 'WORKSPACE_RECOVERY_REQUIRED')
    changed(
      this.#runtimeStore.runtimeEnqueue({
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

  private async node(a: Actor, op: string, input: Json): Promise<object> {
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
          this.#runtimeStore.runtimeActive({
            tenantId: a.tenant,
            spaceId: space(a),
            runId: id(input, 'runId'),
          }),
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

  startDelegate(
    a: Actor,
    child: RuntimeSelection,
    origin: string,
    job: string,
    delegation: string,
    device: string,
    deadline: number,
    now: number,
  ) {
    const t = a.tenant,
      s = space(child.executor)
    const key = Database.id(),
      instance = Database.id()
    const run = this.isolateDelegate(a, child, origin, job)
    const proof = found(this.#runtimeStore.runtimeIsolation({ tenantId: t, spaceId: s, runId: run }))
    deadline = Math.min(deadline, proof.expires_ms)
    this.enqueue(a, child, run, delegation)
    const workspace = found(
      this.#runtimeStore.runtimeJob({ tenantId: t, spaceId: s, jobId: run }),
    ).workspace_id
    this.access.member({ tenant: t, actor: device, space: s, sessionId: '', identityEpoch: 0, node: true }, s)
    changed(this.#runtimeStore.runtimeNode({ tenantId: t, spaceId: s, nodeId: device, seenMs: now }))
    changed(this.#runtimeStore.runtimeClaim({ tenantId: t, spaceId: s, jobId: run, notBeforeMs: Date.now() }))
    changed(
      this.#runtimeStore.runtimeAllocate({
        tenantId: t,
        spaceId: s,
        resourceKey: key,
        workspaceId: workspace,
        allocationId: Database.id(),
        holderId: instance,
        expiresMs: deadline,
      }),
    )
    changed(this.#runtimeStore.runtimeCapacity({ tenantId: t, spaceId: s, resourceKey: key, heldMs: now }))
    changed(
      this.#runtimeStore.runtimeRun({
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
      this.#runtimeStore.runtimeInstance({
        tenantId: t,
        spaceId: s,
        instanceId: instance,
        runId: run,
        resourceKey: key,
        acquiredEpoch: 1,
      }),
    )
    changed(
      this.#runtimeStore.runtimeInstanceLease({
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
      this.#runtimeStore.runtimeRecord({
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
      this.#runtimeStore.runtimeObserve({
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
    return { run, deadline }
  }

  finishDelegate(
    owner: Actor,
    row: Pick<
      Views['CollabChildView'],
      'child_run' | 'child_space' | 'resource_key' | 'owner_epoch' | 'rev' | 'instance_id' | 'lease_id'
    >,
    success: boolean,
    now: number,
  ) {
    const t = owner.tenant
    const run = requiredColumn(row.child_run),
      s = requiredColumn(row.child_space),
      key = row.resource_key
    const request = Database.id(),
      actor = owner.actor,
      state = success ? 'done' : 'aborted'
    const epoch = row.owner_epoch,
      rev = row.rev
    changed(
      this.#runtimeStore.runtimeFinish({ tenantId: t, spaceId: s, runId: run, kind: state, createdMs: now }),
    )
    changed(
      this.#runtimeStore.runtimeRetire({ tenantId: t, spaceId: s, resourceKey: key, ownerEpoch: epoch, rev }),
    )
    changed(
      this.#runtimeStore.runtimeReleaseIntent({
        tenantId: t,
        spaceId: s,
        resourceKey: key,
        ownerEpoch: epoch,
        requestId: request,
        holder: actor,
        createdMs: now,
      }),
    )
    this.releaseIsolated(owner, run, success)
    changed(
      this.#runtimeStore.runtimeObserve({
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
      this.#runtimeStore.runtimeReleaseReceipt({
        confirmedMs: now,
        tenantId: t,
        spaceId: s,
        resourceKey: key,
        ownerEpoch: epoch,
        holder: actor,
      }),
    )
    changed(
      this.#runtimeStore.runtimeRelease({
        tenantId: t,
        spaceId: s,
        resourceKey: key,
        ownerEpoch: epoch,
        rev: rev + 1,
      }),
    )
    changed(this.#runtimeStore.runtimeFree({ releasedMs: now, tenantId: t, spaceId: s, resourceKey: key }))
    changed(
      this.#runtimeStore.runtimeStopInstanceLease({
        endedMs: now,
        tenantId: t,
        spaceId: s,
        instanceId: row.instance_id,
        leaseId: row.lease_id,
      }),
    )
    changed(
      this.#runtimeStore.runtimeStopInstance({
        endedMs: now,
        outcome: state,
        tenantId: t,
        spaceId: s,
        instanceId: row.instance_id,
        acquiredEpoch: epoch,
      }),
    )
    changed(
      this.#runtimeStore.runtimeState({
        state: 'released',
        tenantId: t,
        spaceId: s,
        runId: run,
        previousState: 'active',
      }),
    )
    changed(this.#runtimeStore.runtimeEnd({ state, tenantId: t, spaceId: s, jobId: run }))
  }

  availableEnvironments(q: Readonly<{ tenantId: string; spaceId: string; expiresMs: number | null }>) {
    return this.#runtimeStore.runtimeBindings(q)
  }

  ownedIsolation(q: Readonly<{ tenantId: string; ownerId: string; runId: string }>) {
    return this.#runtimeStore.runtimeByOwner(q)
  }
}
