import type { Views } from '../core/public.ts'
import {
  space,
  requiredColumn,
  Database,
  Failure,
  asObject,
  bool,
  changed,
  choice,
  digest,
  found,
  id,
  only,
  positive,
  shape,
  type Db03Actor,
  type Json,
} from '../core/public.ts'
import { RuntimePart, consumer, current, state } from './service.ts'
import { plan } from './grant.ts'

function payer(a: Db03Actor, row: Views['RuntimeActiveView'] | Views['RuntimeOwnedView']): Db03Actor {
  return {
    tenant: a.tenant,
    actor: row.owner_id,
    space: 'consumer_space' in row ? consumer(row) : a.space,
    sessionId: '',
    identityEpoch: 0,
    node: false,
  }
}

function matches(row: Views['RuntimeActiveView'] | Views['RuntimeOwnedView'], input: Json) {
  current(
    row.owner_epoch === positive(input, 'ownerEpoch') && row.rev === positive(input, 'expectedRevision'),
  )
}

// Detachment ends both execution leases. Only the right to finish cleanup may change hands.
function cleanupExpired(row: Views['RuntimeOwnedView'] | Views['RuntimeSweepView'], at: number) {
  return requiredColumn(row.cleanup_since) <= at - 90_000
}

function inaccessible(error: unknown) {
  return error instanceof Failure && [401, 403, 404].includes(error.status)
}

function recovery(r: Views['RuntimeActiveView']) {
  return r.job_epoch > 1 || r.instance_epoch > 1
}

export function proved(r: Views['RuntimeActiveView'] | Views['RuntimeOwnedView'], input: Json) {
  state(
    id(input, 'providerReceipt') === r.provider_receipt &&
      bool(input, 'stop') &&
      bool(input, 'detached') &&
      bool(input, 'terminated') &&
      bool(input, 'cleaned'),
  )
}

export class Leases extends RuntimePart {
  owner(
    r:
      | Views['RuntimeActiveView']
      | Views['RuntimeInspectView']
      | Views['RuntimeSelectView']
      | Views['RuntimeSweepView'],
  ): Db03Actor {
    const t = r.tenant_id,
      s = r.space_id,
      owner = r.owner_id
    const identity = this.db.access.accessCurrent({ tenantId: t, memberId: owner }),
      scope = consumer(r)
    const membership =
      scope == null
        ? null
        : this.db.access.accessSpace({ tenantId: t, spaceId: scope, memberId: owner, validUntil: Date.now() })
    const suite = this.db.runtime.runtimeSuite({
      tenantId: t,
      spaceId: s,
      suiteId: r.suite_id,
      revision: r.revision,
    })
    if (
      !identity ||
      (scope != null && !membership) ||
      !suite ||
      identity.identity_epoch !== r.identity_epoch ||
      (scope == null ? identity.identity_epoch : membership?.membership_epoch) !== r.membership_epoch ||
      r.check_no !== suite.check_no ||
      (suite.action === 'withdraw' && r.probe !== 1) ||
      !this.runtime.simulated(suite)
    )
      throw Failure.forbidden()
    if (r.synthetic === 0) {
      if (!this.jobs) throw Failure.forbidden()
      this.jobs.recheck(t, r.job_id)
      const env = this.db.runtime.runtimeEnvironment({
        tenantId: t,
        spaceId: s,
        environmentId: requiredColumn(r.environment_id),
      })
      if (!env || !this.runtime.published(env) || env.scope_hash !== suite.scope_hash)
        throw Failure.forbidden()
    }
    return {
      tenant: t,
      actor: owner,
      space: scope,
      sessionId: '',
      identityEpoch: identity.identity_epoch,
      node: false,
    }
  }

  private candidates(a: Db03Actor, input: Json) {
    const provider = 'provider' in input ? choice(input, 'provider', 'fast', 'aliyun') : null
    const job = 'jobId' in input ? id(input, 'jobId') : null
    return this.db.runtime.runtimeSelect({
      tenantId: a.tenant,
      spaceId: space(a),
      notBeforeMs: Date.now(),
      jobId: job,
      provider,
      excludeNode: a.actor,
    })
  }

  // Refresh the issuing principal outside the lease transaction, then recheck before every write.
  async refresh(a: Db03Actor, op: string, input: Json) {
    if (!this.jobs) return
    const action = 'runtime.' + op
    const rows = this.db.transaction(() => {
      this.access.require(a, action)
      if (
        'requestId' in input &&
        this.db.access.accessReceipt({
          tenantId: a.tenant,
          actor: a.actor,
          action,
          requestId: id(input, 'requestId'),
        })
      )
        return []
      if (op === 'claim') return this.candidates(a, input)
      const run = this.ticket(a, input, op === 'status', true)
      if (recovery(run)) {
        current(op === 'status')
        return []
      }
      return run.job_end != null || run.state === 'releasing' ? [] : [run]
    })
    for (const r of rows) {
      if (r.synthetic !== 0) continue
      try {
        await this.jobs.refresh(a.tenant, r.job_id)
      } catch (error) {
        if (op !== 'claim' || 'jobId' in input || !inaccessible(error)) throw error
      }
    }
  }

  claim(a: Db03Actor, input: Json) {
    only(input, 'requestId', 'jobId', 'provider')
    const t = a.tenant,
      s = space(a)
    for (const row of this.candidates(a, input)) {
      let responsible: Db03Actor
      try {
        responsible = this.owner(row)
      } catch (error) {
        if ('jobId' in input || !inaccessible(error)) throw error
        continue
      }
      const now = Date.now(),
        workspace = row.workspace_id,
        run = Database.id(),
        instance = Database.id()
      let expires = Math.min(row.proof_expires, now + 1000 * row.timeout_seconds)
      const reserve = 1000 * row.reserve_seconds
      const resource = this.db.runtime.runtimeResource({ tenantId: t, spaceId: s, workspaceId: workspace })
      let key: string, epoch: number
      if (!resource) {
        if (found(this.db.runtime.runtimeOccupied({ tenantId: t })).n >= 8 || expires <= now + reserve)
          continue
        key = Database.id()
        epoch = 1
        const job =
          row.synthetic === 0
            ? found(this.db.jobs.jobByExecution({ tenantId: t, executionId: row.job_id }))
            : undefined
        this.budget.reserve(
          responsible,
          key,
          'runtime.compute',
          100,
          job ? { basisId: job.basis_id, jobId: job.job_id } : undefined,
        )
        changed(
          this.db.runtime.runtimeAllocate({
            tenantId: t,
            spaceId: s,
            resourceKey: key,
            workspaceId: workspace,
            allocationId: Database.id(),
            holderId: instance,
            expiresMs: expires,
          }),
        )
        changed(this.db.runtime.runtimeCapacity({ tenantId: t, spaceId: s, resourceKey: key, heldMs: now }))
        this.budget.sent(responsible, key)
      } else {
        expires = Math.min(expires, resource.expires_ms, this.authorizedUntil(a, resource.resource_key))
        if (
          resource.owner_kind !== 'custody' ||
          row.provider !== 'aliyun' ||
          resource.hold_until_ms <= now ||
          expires <= now + reserve
        )
          continue
        key = resource.resource_key
        epoch = resource.owner_epoch + 1
        changed(
          this.db.runtime.runtimeReuse({
            holderId: instance,
            tenantId: t,
            spaceId: s,
            resourceKey: key,
            ownerEpoch: epoch - 1,
            rev: resource.rev,
            holdUntilMs: now,
            expiresMs: now + reserve,
          }),
        )
      }
      const job = row.job_id
      changed(this.db.runtime.runtimeNode({ tenantId: t, spaceId: s, nodeId: a.actor, seenMs: now }))
      changed(this.db.runtime.runtimeClaim({ tenantId: t, spaceId: s, jobId: job, notBeforeMs: now }))
      changed(
        this.db.runtime.runtimeRun({
          tenantId: t,
          spaceId: s,
          runId: run,
          jobId: job,
          nodeId: a.actor,
          state: resource ? 'allocated' : 'creating',
          startedMs: now,
          deadlineMs: expires,
        }),
      )
      changed(
        this.db.runtime.runtimeLease({
          tenantId: t,
          spaceId: s,
          runId: run,
          leaseId: Database.id(),
          holder: a.actor,
          expiresMs: Math.min(now + 120000, expires),
        }),
      )
      changed(
        this.db.runtime.runtimeInstance({
          tenantId: t,
          spaceId: s,
          instanceId: instance,
          runId: run,
          resourceKey: key,
          acquiredEpoch: epoch,
        }),
      )
      changed(
        this.db.runtime.runtimeInstanceLease({
          tenantId: t,
          spaceId: s,
          instanceId: instance,
          leaseId: Database.id(),
          holder: a.actor,
          expiresMs: Math.min(now + 90000, expires),
        }),
      )
      changed(
        this.db.runtime.runtimeMountPlan({
          tenantId: t,
          spaceId: s,
          runId: run,
          mountId: Database.id(),
          candidateId: Database.id(),
          baseVersion: row.version,
        }),
      )
      changed(
        this.db.runtime.runtimeNextWriter({
          tenantId: t,
          spaceId: s,
          workspaceId: workspace,
          writerEpoch: row.writer_epoch,
        }),
      )
      changed(
        this.db.runtime.runtimeWriter({
          tenantId: t,
          spaceId: s,
          workspaceId: workspace,
          writerEpoch: row.writer_epoch + 1,
          runId: run,
        }),
      )
      return plan(
        a,
        found(this.db.runtime.runtimeActive({ tenantId: t, spaceId: s, runId: run })),
        !!resource,
      )
    }
    return { state: 'idle' }
  }

  ticket(a: Db03Actor, input: Json, status: boolean, cleanup: boolean) {
    const token = asObject(input.ticket)
    shape(
      token,
      'jobId',
      'runId',
      'instanceId',
      'jobLease',
      'instanceLease',
      'jobEpoch',
      'instanceEpoch',
      'ownerEpoch',
      'writerEpoch',
    )
    const r = found(
      this.db.runtime.runtimeActive({ tenantId: a.tenant, spaceId: space(a), runId: id(token, 'runId') }),
    )
    current(
      a.actor === r.node_id &&
        id(token, 'jobId') === r.job_id &&
        id(token, 'instanceId') === r.instance_id &&
        id(token, 'jobLease') === r.job_lease &&
        id(token, 'instanceLease') === r.instance_lease &&
        positive(token, 'jobEpoch') === r.job_epoch &&
        positive(token, 'instanceEpoch') === r.instance_epoch &&
        positive(token, 'ownerEpoch') === r.acquired_epoch &&
        positive(token, 'writerEpoch') === r.issued_writer,
    )
    if (status && r.job_end != null) return r
    const now = Date.now()
    current(
      r.job_end == null &&
        r.instance_end == null &&
        r.writer_end == null &&
        r.job_until > now &&
        r.instance_until > now &&
        r.owner_epoch === r.acquired_epoch &&
        r.instance_id === r.holder_id &&
        r.issued_writer === r.writer_epoch &&
        r.job_state === 'running',
    )
    if (recovery(r)) current(cleanup || status)
    else if (!cleanup && !(status && r.state === 'releasing')) {
      current(r.deadline_ms > now && r.expires_ms > now)
      this.owner(r)
    }
    return r
  }

  transition(r: Views['RuntimeActiveView'], next: string) {
    changed(
      this.db.runtime.runtimeState({
        state: next,
        tenantId: r.tenant_id,
        spaceId: r.space_id,
        runId: r.run_id,
        previousState: r.state,
      }),
    )
  }

  observation(r: Views['RuntimeActiveView'] | Views['RuntimeOwnedView'], input: Json, kind: string) {
    changed(
      this.db.runtime.runtimeObserve({
        tenantId: r.tenant_id,
        spaceId: r.space_id,
        resourceKey: r.resource_key,
        ownerEpoch: r.owner_epoch,
        requestId: id(input, 'requestId'),
        kind,
        proofHash: digest(input),
        observedMs: Date.now(),
      }),
    )
  }

  renew(r: Views['RuntimeActiveView'], input: Json) {
    shape(input, 'ticket', 'requestId')
    const now = Date.now(),
      tail = Math.min(r.expires_ms, r.deadline_ms)
    const job = Math.min(tail, now + 120000),
      instance = Math.min(tail, now + 90000)
    current(tail > now && !['pending', 'releasing'].includes(r.state))
    changed(
      this.db.runtime.runtimeRenewJob({
        expiresMs: job,
        tenantId: r.tenant_id,
        spaceId: r.space_id,
        runId: r.run_id,
        leaseId: r.job_lease,
        jobEpoch: r.job_epoch,
        holder: r.node_id,
        previousExpiresMs: now,
      }),
    )
    changed(
      this.db.runtime.runtimeRenewInstance({
        expiresMs: instance,
        tenantId: r.tenant_id,
        spaceId: r.space_id,
        instanceId: r.instance_id,
        leaseId: r.instance_lease,
        instanceEpoch: r.instance_epoch,
        holder: r.node_id,
        previousExpiresMs: now,
      }),
    )
    return { jobExpiresAt: job, instanceExpiresAt: instance }
  }

  observe(a: Db03Actor, r: Views['RuntimeActiveView'], input: Json) {
    const result = choice(input, 'outcome', 'unique', 'unknown', 'unallocated')
    state(['creating', 'pending'].includes(r.state))
    const t = a.tenant,
      s = space(a),
      key = r.resource_key
    let receipt: string | null = null
    if (result === 'unique') {
      shape(input, 'requestId', 'ticket', 'outcome', 'providerReceipt')
      receipt = id(input, 'providerReceipt')
      if (this.db.runtime.runtimeFindReceipt({ providerReceipt: receipt })) throw Failure.invisible()
    } else if (result === 'unallocated') {
      shape(input, 'requestId', 'ticket', 'outcome', 'finalRefusal')
      state(bool(input, 'finalRefusal'))
      changed(
        this.db.runtime.runtimeUnallocated({
          tenantId: t,
          spaceId: s,
          resourceKey: key,
          ownerEpoch: r.owner_epoch,
          rev: r.rev,
        }),
      )
      changed(
        this.db.runtime.runtimeFree({ releasedMs: Date.now(), tenantId: t, spaceId: s, resourceKey: key }),
      )
      this.budget.settle(payer(a, r), key, 0)
      this.observation(r, input, 'unallocated')
      this.close(a, r, 'aborted')
      return { state: 'aborted' }
    } else shape(input, 'requestId', 'ticket', 'outcome')
    let next = result === 'unique' ? 'allocated' : 'pending'
    this.observation(r, input, result)
    changed(
      this.db.runtime.runtimeRecord({
        ownerKind: result === 'unique' ? 'active' : 'pending',
        providerReceipt: receipt,
        tenantId: t,
        spaceId: s,
        resourceKey: key,
        ownerEpoch: r.owner_epoch,
        holderId: r.instance_id,
        rev: r.rev,
      }),
    )
    if (result === 'unique' && recovery(r)) {
      this.retire(
        a,
        found(this.db.runtime.runtimeActive({ tenantId: t, spaceId: s, runId: r.run_id })),
        id(input, 'requestId'),
      )
      next = 'releasing'
    }
    this.transition(r, next)
    return { state: next }
  }

  retire(a: Db03Actor, r: Views['RuntimeActiveView'] | Views['RuntimeOwnedView'], request: string) {
    const key = r.resource_key
    changed(
      this.db.runtime.runtimeRetire({
        tenantId: a.tenant,
        spaceId: space(a),
        resourceKey: key,
        ownerEpoch: r.owner_epoch,
        rev: r.rev,
      }),
    )
    changed(
      this.db.runtime.runtimeReleaseIntent({
        tenantId: a.tenant,
        spaceId: space(a),
        resourceKey: key,
        ownerEpoch: r.owner_epoch,
        requestId: request,
        holder: a.actor,
        createdMs: Date.now(),
      }),
    )
  }

  abort(a: Db03Actor, r: Views['RuntimeActiveView'], input: Json) {
    shape(input, 'ticket', 'requestId')
    if (r.state === 'releasing') {
      changed(this.db.runtime.runtimeCancel({ tenantId: a.tenant, spaceId: space(a), runId: r.run_id }))
      return { state: 'releasing' }
    }
    state(r.owner_kind === 'active')
    if (r.finish_kind === 'complete')
      changed(this.db.runtime.runtimeCancel({ tenantId: a.tenant, spaceId: space(a), runId: r.run_id }))
    else
      changed(
        this.db.runtime.runtimeFinish({
          tenantId: a.tenant,
          spaceId: space(a),
          runId: r.run_id,
          kind: 'abort',
          createdMs: Date.now(),
        }),
      )
    this.retire(a, r, id(input, 'requestId'))
    this.transition(r, 'releasing')
    return { state: 'releasing' }
  }

  free(a: Db03Actor, r: Views['RuntimeActiveView'] | Views['RuntimeOwnedView']) {
    const now = Date.now(),
      t = a.tenant,
      s = space(a),
      key = r.resource_key
    changed(
      this.db.runtime.runtimeReleaseReceipt({
        confirmedMs: now,
        tenantId: t,
        spaceId: s,
        resourceKey: key,
        ownerEpoch: r.owner_epoch,
        holder: a.actor,
      }),
    )
    changed(
      this.db.runtime.runtimeRelease({
        tenantId: t,
        spaceId: s,
        resourceKey: key,
        ownerEpoch: r.owner_epoch,
        rev: r.rev,
      }),
    )
    changed(this.db.runtime.runtimeFree({ releasedMs: now, tenantId: t, spaceId: s, resourceKey: key }))
    this.budget.settle(payer(a, r), key, 60)
  }

  close(a: Db03Actor, r: Views['RuntimeActiveView'], outcome: string) {
    const now = Date.now(),
      t = a.tenant,
      s = space(a),
      run = r.run_id,
      instance = r.instance_id
    changed(
      this.db.runtime.runtimeStopWriter({
        endedMs: now,
        tenantId: t,
        spaceId: s,
        runId: run,
        writerEpoch: r.issued_writer,
      }),
    )
    changed(
      this.db.runtime.runtimeStopInstance({
        endedMs: now,
        outcome,
        tenantId: t,
        spaceId: s,
        instanceId: instance,
        acquiredEpoch: r.acquired_epoch,
      }),
    )
    changed(
      this.db.runtime.runtimeStopInstanceLease({
        endedMs: now,
        tenantId: t,
        spaceId: s,
        instanceId: instance,
        leaseId: r.instance_lease,
      }),
    )
    changed(
      this.db.runtime.runtimeStopJobLease({
        endedMs: now,
        tenantId: t,
        spaceId: s,
        runId: run,
        leaseId: r.job_lease,
      }),
    )
    changed(
      this.db.runtime.runtimeEnd({
        state: outcome === 'aborted' ? 'aborted' : 'done',
        tenantId: t,
        spaceId: s,
        jobId: r.job_id,
      }),
    )
    if (outcome === 'aborted' && r.synthetic === 0) {
      if (!this.jobs) throw Failure.unavailable()
      this.jobs.failed(t, r.job_id, !this.db.runtime.runtimeResult({ tenantId: t, spaceId: s, runId: run }))
    }
    this.transition(r, outcome)
  }

  private dispatched(a: Db03Actor, row: Views['RuntimeOwnedView'], input: Json) {
    if (a.actor !== row.cleaner || id(input, 'cleanupRequest') !== row.cleanup_request)
      throw Failure.invisible()
    state(row.owner_kind === 'cleaning' && row.workspace_id === row.holder_id && row.confirmed_ms == null)
    current(!cleanupExpired(row, Date.now()))
    return row.dispatched_ms != null
  }

  cleanupStatus(a: Db03Actor, input: Json) {
    shape(input, 'resourceKey', 'ownerEpoch', 'expectedRevision', 'cleanupRequest')
    const row = found(
      this.db.runtime.runtimeOwned({
        tenantId: a.tenant,
        spaceId: space(a),
        resourceKey: id(input, 'resourceKey'),
      }),
    )
    matches(row, input)
    return { state: 'cleaning', sent: this.dispatched(a, row, input) }
  }

  authorizedUntil(a: Db03Actor, key: string) {
    return (
      this.db.runtime.runtimeHoldPolicy({ tenantId: a.tenant, spaceId: space(a), originKey: key })
        ?.authorized_until ?? 0
    )
  }

  sweep(a: Db03Actor, input: Json) {
    only(input, 'sweep', 'provider')
    state(bool(input, 'sweep'))
    const at = Date.now()
    const provider = 'provider' in input ? choice(input, 'provider', 'aliyun', 'fast') : 'aliyun'
    for (const row of this.db.runtime.runtimeSweep({
      tenantId: a.tenant,
      spaceId: space(a),
      provider,
      nowMs: at,
    })) {
      const key = row.resource_key
      const request = {
        resourceKey: key,
        ownerEpoch: row.owner_epoch,
        expectedRevision: row.rev,
      }
      if (row.ended_ms == null) return { state: 'reclaim', ...request }
      if (row.owner_kind === 'cleaning') {
        if (cleanupExpired(row, at))
          return { state: 'takeover', ...request, cleanupRequest: row.cleanup_request }
        if (a.actor !== row.cleaner) continue
        return {
          state: 'resume',
          cleanupRequest: row.cleanup_request,
          plan: this.cleanupPlan(row, row.rev),
        }
      }
      const expired = row.hold_until_ms <= at
      if (!expired && this.authorizedUntil(a, key) > at) {
        try {
          this.owner(row)
          continue
        } catch (error) {
          if (!(error instanceof Failure) || error.status !== 403) throw error
        }
      }
      return { state: 'cleanup', ...request, reason: expired ? 'expired' : 'retire' }
    }
    return { state: 'idle' }
  }

  private cleanupPlan(row: Views['RuntimeOwnedView'] | Views['RuntimeSweepView'], revision: number) {
    return {
      state: 'cleaning',
      revision,
      resourceKey: row.resource_key,
      allocationId: row.allocation_id,
      providerReceipt: row.provider_receipt,
      ownerEpoch: row.owner_epoch,
      expiresAt: row.expires_ms,
      scope: row.scope_hash,
      version: row.version,
    }
  }
  cleanup(a: Db03Actor, input: Json) {
    const t = a.tenant,
      s = space(a),
      key = id(input, 'resourceKey')
    const row = found(this.db.runtime.runtimeOwned({ tenantId: t, spaceId: s, resourceKey: key }))
    matches(row, input)
    if ('takeover' in input) {
      shape(input, 'requestId', 'resourceKey', 'ownerEpoch', 'expectedRevision', 'cleanupRequest', 'takeover')
      this.access.require(a, 'runtime.reclaim')
      state(
        bool(input, 'takeover') &&
          row.owner_kind === 'cleaning' &&
          row.workspace_id === row.holder_id &&
          row.confirmed_ms == null &&
          id(input, 'cleanupRequest') === row.cleanup_request,
      )
      current(cleanupExpired(row, Date.now()))
      const epoch = row.owner_epoch,
        revision = row.rev
      changed(
        this.db.runtime.runtimeHandoff({
          tenantId: t,
          spaceId: s,
          resourceKey: key,
          ownerEpoch: epoch,
          rev: revision,
        }),
      )
      changed(
        this.db.runtime.runtimeAssumeCleanup({
          holder: a.actor,
          tenantId: t,
          spaceId: s,
          resourceKey: key,
          ownerEpoch: epoch,
        }),
      )
      this.observation(row, input, 'cleanup_takeover')
      return this.cleanupPlan(row, revision + 1)
    }
    if ('dispatch' in input) {
      shape(input, 'requestId', 'resourceKey', 'ownerEpoch', 'expectedRevision', 'cleanupRequest', 'dispatch')
      state(bool(input, 'dispatch') && !this.dispatched(a, row, input))
      changed(
        this.db.runtime.runtimeDispatchCleanup({
          dispatchedMs: Date.now(),
          tenantId: t,
          spaceId: s,
          resourceKey: key,
          ownerEpoch: row.owner_epoch,
          holder: a.actor,
          requestId: id(input, 'cleanupRequest'),
        }),
      )
      return { state: 'cleaning', sent: true }
    }
    if (!('terminated' in input)) {
      shape(input, 'requestId', 'resourceKey', 'ownerEpoch', 'expectedRevision', 'reason')
      const reason = choice(input, 'reason', 'expired', 'retire')
      state(row.owner_kind === 'custody' && (reason === 'retire' || row.hold_until_ms <= Date.now()))
      this.retire(a, row, id(input, 'requestId'))
      return this.cleanupPlan(row, row.rev + 1)
    }
    shape(
      input,
      'requestId',
      'resourceKey',
      'ownerEpoch',
      'expectedRevision',
      'cleanupRequest',
      'stop',
      'terminated',
      'cleaned',
      'detached',
      'providerReceipt',
    )
    state(this.dispatched(a, row, input))
    proved(row, input)
    this.free(a, row)
    return { state: 'released' }
  }

  // A replacement node only acquires the right to reconcile and release, never to replay generation.
  reclaim(a: Db03Actor, input: Json) {
    shape(input, 'requestId', 'resourceKey', 'ownerEpoch', 'expectedRevision')
    const t = a.tenant,
      s = space(a),
      key = id(input, 'resourceKey')
    const r = found(this.db.runtime.runtimeExpired({ tenantId: t, spaceId: s, resourceKey: key }))
    matches(r, input)
    const at = Date.now()
    current(r.job_until <= at || r.instance_until <= at)
    const run = r.run_id,
      kind = r.owner_kind
    changed(this.db.runtime.runtimeNode({ tenantId: t, spaceId: s, nodeId: a.actor, seenMs: at }))
    changed(
      this.db.runtime.runtimeRecoverJob({
        leaseId: Database.id(),
        holder: a.actor,
        expiresMs: at + 120000,
        tenantId: t,
        spaceId: s,
        runId: run,
        previousLeaseId: r.job_lease,
        jobEpoch: r.job_epoch,
      }),
    )
    changed(
      this.db.runtime.runtimeRecoverInstance({
        leaseId: Database.id(),
        holder: a.actor,
        expiresMs: at + 90000,
        tenantId: t,
        spaceId: s,
        instanceId: r.instance_id,
        previousLeaseId: r.instance_lease,
        instanceEpoch: r.instance_epoch,
      }),
    )
    const allocated = kind === 'active' || kind === 'cleaning'
    if (kind === 'active') this.retire(a, r, id(input, 'requestId'))
    else {
      changed(
        this.db.runtime.runtimeHandoff({
          tenantId: t,
          spaceId: s,
          resourceKey: key,
          ownerEpoch: r.owner_epoch,
          rev: r.rev,
        }),
      )
      if (kind === 'cleaning')
        changed(
          this.db.runtime.runtimeAssumeCleanup({
            holder: a.actor,
            tenantId: t,
            spaceId: s,
            resourceKey: key,
            ownerEpoch: r.owner_epoch,
          }),
        )
    }
    if (r.finish_kind == null)
      changed(
        this.db.runtime.runtimeFinish({ tenantId: t, spaceId: s, runId: run, kind: 'abort', createdMs: at }),
      )
    else if (
      r.finish_kind === 'complete' &&
      !this.db.runtime.runtimeCandidate({ tenantId: t, spaceId: s, copyId: r.candidate_id, runId: run })
    )
      changed(this.db.runtime.runtimeCancel({ tenantId: t, spaceId: s, runId: run }))
    changed(
      this.db.runtime.runtimeRecover({
        nodeId: a.actor,
        state: allocated ? 'releasing' : 'pending',
        tenantId: t,
        spaceId: s,
        runId: run,
        previousNodeId: r.node_id,
        previousState: r.state,
      }),
    )
    this.observation(r, input, 'reclaim')
    return plan(a, found(this.db.runtime.runtimeActive({ tenantId: t, spaceId: s, runId: run })), allocated)
  }
}
