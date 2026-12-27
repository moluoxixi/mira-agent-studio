import {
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
  type Row,
} from '../core/public.ts'
import { RuntimePart, consumer, current, state } from './service.ts'
import { plan } from './grant.ts'

function payer(a: Db03Actor, row: Row): Db03Actor {
  return {
    tenant: a.tenant,
    actor: row.text('owner_id'),
    space: 'consumer_space' in row.fields ? consumer(row) : a.space,
    sessionId: '',
    identityEpoch: 0,
    node: false,
  }
}

function matches(row: Row, input: Json) {
  current(
    row.number('owner_epoch') === positive(input, 'ownerEpoch') &&
      row.number('rev') === positive(input, 'expectedRevision'),
  )
}

// Detachment ends both execution leases. Only the right to finish cleanup may change hands.
function cleanupExpired(row: Row, at: number) {
  return row.number('cleanup_since') <= at - 90_000
}

function inaccessible(error: unknown) {
  return error instanceof Failure && [401, 403, 404].includes(error.status)
}

function recovery(r: Row) {
  return r.number('job_epoch') > 1 || r.number('instance_epoch') > 1
}

export function proved(r: Row, input: Json) {
  state(
    id(input, 'providerReceipt') === r.fields.provider_receipt &&
      bool(input, 'stop') &&
      bool(input, 'detached') &&
      bool(input, 'terminated') &&
      bool(input, 'cleaned'),
  )
}

export class Leases extends RuntimePart {
  owner(r: Row): Db03Actor {
    const t = r.text('tenant_id'),
      s = r.text('space_id'),
      owner = r.text('owner_id')
    const identity = this.db.one('access.current', t, owner),
      scope = consumer(r)
    const membership = scope == null ? identity : this.db.one('access.space', t, scope, owner, Date.now())
    const suite = this.db.one('runtime.suite', t, s, r.text('suite_id'), r.number('revision'))
    if (
      !identity ||
      !membership ||
      !suite ||
      identity.number('identity_epoch') !== r.number('identity_epoch') ||
      (scope == null ? identity.number('identity_epoch') : membership.number('membership_epoch')) !==
        r.number('membership_epoch') ||
      r.number('check_no') !== suite.number('check_no') ||
      (suite.fields.action === 'withdraw' && r.number('probe') !== 1) ||
      !this.runtime.simulated(suite)
    )
      throw Failure.forbidden()
    if (r.number('synthetic') === 0) {
      if (!this.jobs) throw Failure.forbidden()
      this.jobs.recheck(t, r.text('job_id'))
      const env = this.db.one('runtime.environment', t, s, r.text('environment_id'))
      if (!env || !this.runtime.published(env) || env.text('scope_hash') !== suite.text('scope_hash'))
        throw Failure.forbidden()
    }
    return {
      tenant: t,
      actor: owner,
      space: scope,
      sessionId: '',
      identityEpoch: identity.number('identity_epoch'),
      node: false,
    }
  }

  private candidates(a: Db03Actor, input: Json) {
    const provider = 'provider' in input ? choice(input, 'provider', 'fast', 'aliyun') : null
    const job = 'jobId' in input ? id(input, 'jobId') : null
    return this.db.all('runtime.select', a.tenant, a.space, Date.now(), job, job, provider, provider, a.actor)
  }

  // Refresh the issuing principal outside the lease transaction, then recheck before every write.
  async refresh(a: Db03Actor, op: string, input: Json) {
    if (!this.jobs) return
    const action = 'runtime.' + op
    const rows = this.db.transaction(() => {
      this.access.require(a, action)
      if (
        'requestId' in input &&
        this.db.one('access.receipt', a.tenant, a.actor, action, id(input, 'requestId'))
      )
        return []
      if (op === 'claim') return this.candidates(a, input)
      const run = this.ticket(a, input, op === 'status', true)
      if (recovery(run)) {
        current(op === 'status')
        return []
      }
      return run.fields.job_end != null || run.text('state') === 'releasing' ? [] : [run]
    })
    for (const r of rows) {
      if (r.number('synthetic') !== 0) continue
      try {
        await this.jobs.refresh(a.tenant, r.text('job_id'))
      } catch (error) {
        if (op !== 'claim' || 'jobId' in input || !inaccessible(error)) throw error
      }
    }
  }

  claim(a: Db03Actor, input: Json) {
    only(input, 'requestId', 'jobId', 'provider')
    const t = a.tenant,
      s = a.space
    for (const row of this.candidates(a, input)) {
      let responsible: Db03Actor
      try {
        responsible = this.owner(row)
      } catch (error) {
        if ('jobId' in input || !inaccessible(error)) throw error
        continue
      }
      const now = Date.now(),
        workspace = row.text('workspace_id'),
        run = Database.id(),
        instance = Database.id()
      let expires = Math.min(row.number('proof_expires'), now + 1000 * row.number('timeout_seconds'))
      const reserve = 1000 * row.number('reserve_seconds')
      const resource = this.db.one('runtime.resource', t, s, workspace)
      let key: string, epoch: number
      if (!resource) {
        if (found(this.db.one('runtime.occupied', t)).number('n') >= 8 || expires <= now + reserve) continue
        key = Database.id()
        epoch = 1
        const job =
          row.number('synthetic') === 0
            ? found(this.db.one('job.byExecution', t, row.text('job_id')))
            : undefined
        this.budget.reserve(
          responsible,
          key,
          'runtime.compute',
          100,
          job ? { basisId: job.text('basis_id'), jobId: job.text('job_id') } : undefined,
        )
        changed(this.db.update('runtime.allocate', t, s, key, workspace, Database.id(), instance, expires))
        changed(this.db.update('runtime.capacity', t, s, key, now))
        this.budget.sent(responsible, key)
      } else {
        expires = Math.min(
          expires,
          resource.number('expires_ms'),
          this.authorizedUntil(a, resource.text('resource_key')),
        )
        if (
          resource.text('owner_kind') !== 'custody' ||
          row.text('provider') !== 'aliyun' ||
          resource.number('hold_until_ms') <= now ||
          expires <= now + reserve
        )
          continue
        key = resource.text('resource_key')
        epoch = resource.number('owner_epoch') + 1
        changed(
          this.db.update(
            'runtime.reuse',
            instance,
            t,
            s,
            key,
            epoch - 1,
            resource.number('rev'),
            now,
            now + reserve,
          ),
        )
      }
      const job = row.text('job_id')
      changed(this.db.update('runtime.node', t, s, a.actor, now))
      changed(this.db.update('runtime.claim', t, s, job, now))
      changed(
        this.db.update(
          'runtime.run',
          t,
          s,
          run,
          job,
          a.actor,
          resource ? 'allocated' : 'creating',
          now,
          expires,
        ),
      )
      changed(
        this.db.update('runtime.lease', t, s, run, Database.id(), a.actor, Math.min(now + 120000, expires)),
      )
      changed(this.db.update('runtime.instance', t, s, instance, run, key, epoch))
      changed(
        this.db.update(
          'runtime.instanceLease',
          t,
          s,
          instance,
          Database.id(),
          a.actor,
          Math.min(now + 90000, expires),
        ),
      )
      changed(
        this.db.update('runtime.mountPlan', t, s, run, Database.id(), Database.id(), row.number('version')),
      )
      changed(this.db.update('runtime.nextWriter', t, s, workspace, row.number('writer_epoch')))
      changed(this.db.update('runtime.writer', t, s, workspace, row.number('writer_epoch') + 1, run))
      return plan(a, found(this.db.one('runtime.active', t, s, run)), !!resource)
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
    const r = found(this.db.one('runtime.active', a.tenant, a.space, id(token, 'runId')))
    current(
      a.actor === r.text('node_id') &&
        id(token, 'jobId') === r.text('job_id') &&
        id(token, 'instanceId') === r.text('instance_id') &&
        id(token, 'jobLease') === r.text('job_lease') &&
        id(token, 'instanceLease') === r.text('instance_lease') &&
        positive(token, 'jobEpoch') === r.number('job_epoch') &&
        positive(token, 'instanceEpoch') === r.number('instance_epoch') &&
        positive(token, 'ownerEpoch') === r.number('acquired_epoch') &&
        positive(token, 'writerEpoch') === r.number('issued_writer'),
    )
    if (status && r.fields.job_end != null) return r
    const now = Date.now()
    current(
      r.fields.job_end == null &&
        r.fields.instance_end == null &&
        r.fields.writer_end == null &&
        r.number('job_until') > now &&
        r.number('instance_until') > now &&
        r.number('owner_epoch') === r.number('acquired_epoch') &&
        r.text('instance_id') === r.text('holder_id') &&
        r.number('issued_writer') === r.number('writer_epoch') &&
        r.text('job_state') === 'running',
    )
    if (recovery(r)) current(cleanup || status)
    else if (!cleanup && !(status && r.text('state') === 'releasing')) {
      current(r.number('deadline_ms') > now && r.number('expires_ms') > now)
      this.owner(r)
    }
    return r
  }

  transition(r: Row, next: string) {
    changed(
      this.db.update(
        'runtime.state',
        next,
        r.text('tenant_id'),
        r.text('space_id'),
        r.text('run_id'),
        r.text('state'),
      ),
    )
  }

  observation(r: Row, input: Json, kind: string) {
    changed(
      this.db.update(
        'runtime.observe',
        r.text('tenant_id'),
        r.text('space_id'),
        r.text('resource_key'),
        r.number('owner_epoch'),
        id(input, 'requestId'),
        kind,
        digest(input),
        Date.now(),
      ),
    )
  }

  renew(r: Row, input: Json) {
    shape(input, 'ticket', 'requestId')
    const now = Date.now(),
      tail = Math.min(r.number('expires_ms'), r.number('deadline_ms'))
    const job = Math.min(tail, now + 120000),
      instance = Math.min(tail, now + 90000)
    current(tail > now && !['pending', 'releasing'].includes(r.text('state')))
    changed(
      this.db.update(
        'runtime.renewJob',
        job,
        r.text('tenant_id'),
        r.text('space_id'),
        r.text('run_id'),
        r.text('job_lease'),
        r.number('job_epoch'),
        r.text('node_id'),
        now,
      ),
    )
    changed(
      this.db.update(
        'runtime.renewInstance',
        instance,
        r.text('tenant_id'),
        r.text('space_id'),
        r.text('instance_id'),
        r.text('instance_lease'),
        r.number('instance_epoch'),
        r.text('node_id'),
        now,
      ),
    )
    return { jobExpiresAt: job, instanceExpiresAt: instance }
  }

  observe(a: Db03Actor, r: Row, input: Json) {
    const result = choice(input, 'outcome', 'unique', 'unknown', 'unallocated')
    state(['creating', 'pending'].includes(r.text('state')))
    const t = a.tenant,
      s = a.space,
      key = r.text('resource_key')
    let receipt: string | null = null
    if (result === 'unique') {
      shape(input, 'requestId', 'ticket', 'outcome', 'providerReceipt')
      receipt = id(input, 'providerReceipt')
      if (this.db.one('runtime.findReceipt', receipt)) throw Failure.invisible()
    } else if (result === 'unallocated') {
      shape(input, 'requestId', 'ticket', 'outcome', 'finalRefusal')
      state(bool(input, 'finalRefusal'))
      changed(this.db.update('runtime.unallocated', t, s, key, r.number('owner_epoch'), r.number('rev')))
      changed(this.db.update('runtime.free', Date.now(), t, s, key))
      this.budget.settle(payer(a, r), key, 0)
      this.observation(r, input, 'unallocated')
      this.close(a, r, 'aborted')
      return { state: 'aborted' }
    } else shape(input, 'requestId', 'ticket', 'outcome')
    let next = result === 'unique' ? 'allocated' : 'pending'
    this.observation(r, input, result)
    changed(
      this.db.update(
        'runtime.record',
        result === 'unique' ? 'active' : 'pending',
        receipt,
        t,
        s,
        key,
        r.number('owner_epoch'),
        r.text('instance_id'),
        r.number('rev'),
      ),
    )
    if (result === 'unique' && recovery(r)) {
      this.retire(a, found(this.db.one('runtime.active', t, s, r.text('run_id'))), id(input, 'requestId'))
      next = 'releasing'
    }
    this.transition(r, next)
    return { state: next }
  }

  retire(a: Db03Actor, r: Row, request: string) {
    const key = r.text('resource_key')
    changed(
      this.db.update('runtime.retire', a.tenant, a.space, key, r.number('owner_epoch'), r.number('rev')),
    )
    changed(
      this.db.update(
        'runtime.releaseIntent',
        a.tenant,
        a.space,
        key,
        r.number('owner_epoch'),
        request,
        a.actor,
        Date.now(),
      ),
    )
  }

  abort(a: Db03Actor, r: Row, input: Json) {
    shape(input, 'ticket', 'requestId')
    if (r.text('state') === 'releasing') {
      changed(this.db.update('runtime.cancel', a.tenant, a.space, r.text('run_id')))
      return { state: 'releasing' }
    }
    state(r.text('owner_kind') === 'active')
    if (r.fields.finish_kind === 'complete')
      changed(this.db.update('runtime.cancel', a.tenant, a.space, r.text('run_id')))
    else changed(this.db.update('runtime.finish', a.tenant, a.space, r.text('run_id'), 'abort', Date.now()))
    this.retire(a, r, id(input, 'requestId'))
    this.transition(r, 'releasing')
    return { state: 'releasing' }
  }

  free(a: Db03Actor, r: Row) {
    const now = Date.now(),
      t = a.tenant,
      s = a.space,
      key = r.text('resource_key')
    changed(this.db.update('runtime.releaseReceipt', now, t, s, key, r.number('owner_epoch'), a.actor))
    changed(this.db.update('runtime.release', t, s, key, r.number('owner_epoch'), r.number('rev')))
    changed(this.db.update('runtime.free', now, t, s, key))
    this.budget.settle(payer(a, r), key, 60)
  }

  close(a: Db03Actor, r: Row, outcome: string) {
    const now = Date.now(),
      t = a.tenant,
      s = a.space,
      run = r.text('run_id'),
      instance = r.text('instance_id')
    changed(this.db.update('runtime.stopWriter', now, t, s, run, r.number('issued_writer')))
    changed(this.db.update('runtime.stopInstance', now, outcome, t, s, instance, r.number('acquired_epoch')))
    changed(this.db.update('runtime.stopInstanceLease', now, t, s, instance, r.text('instance_lease')))
    changed(this.db.update('runtime.stopJobLease', now, t, s, run, r.text('job_lease')))
    changed(this.db.update('runtime.end', outcome === 'aborted' ? 'aborted' : 'done', t, s, r.text('job_id')))
    if (outcome === 'aborted' && r.number('synthetic') === 0) {
      if (!this.jobs) throw Failure.unavailable()
      this.jobs.failed(t, r.text('job_id'), !this.db.one('runtime.result', t, s, run))
    }
    this.transition(r, outcome)
  }

  private dispatched(a: Db03Actor, row: Row, input: Json) {
    if (a.actor !== row.fields.cleaner || id(input, 'cleanupRequest') !== row.fields.cleanup_request)
      throw Failure.invisible()
    state(
      row.text('owner_kind') === 'cleaning' &&
        row.text('workspace_id') === row.text('holder_id') &&
        row.fields.confirmed_ms == null,
    )
    current(!cleanupExpired(row, Date.now()))
    return row.fields.dispatched_ms != null
  }

  cleanupStatus(a: Db03Actor, input: Json) {
    shape(input, 'resourceKey', 'ownerEpoch', 'expectedRevision', 'cleanupRequest')
    const row = found(this.db.one('runtime.owned', a.tenant, a.space, id(input, 'resourceKey')))
    matches(row, input)
    return { state: 'cleaning', sent: this.dispatched(a, row, input) }
  }

  authorizedUntil(a: Db03Actor, key: string) {
    return this.db.one('runtime.holdPolicy', a.tenant, a.space, key)?.number('authorized_until') ?? 0
  }

  sweep(a: Db03Actor, input: Json) {
    only(input, 'sweep', 'provider')
    state(bool(input, 'sweep'))
    const at = Date.now()
    const provider = 'provider' in input ? choice(input, 'provider', 'aliyun', 'fast') : 'aliyun'
    for (const row of this.db.all('runtime.sweep', a.tenant, a.space, provider, at)) {
      const key = row.text('resource_key')
      const request = {
        resourceKey: key,
        ownerEpoch: row.number('owner_epoch'),
        expectedRevision: row.number('rev'),
      }
      if (row.fields.ended_ms == null) return { state: 'reclaim', ...request }
      if (row.text('owner_kind') === 'cleaning') {
        if (cleanupExpired(row, at))
          return { state: 'takeover', ...request, cleanupRequest: row.text('cleanup_request') }
        if (a.actor !== row.text('cleaner')) continue
        return {
          state: 'resume',
          cleanupRequest: row.text('cleanup_request'),
          plan: this.cleanupPlan(row, row.number('rev')),
        }
      }
      const expired = row.number('hold_until_ms') <= at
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

  private cleanupPlan(row: Row, revision: number) {
    return {
      state: 'cleaning',
      revision,
      resourceKey: row.text('resource_key'),
      allocationId: row.text('allocation_id'),
      providerReceipt: row.text('provider_receipt'),
      ownerEpoch: row.number('owner_epoch'),
      expiresAt: row.number('expires_ms'),
      scope: row.text('scope_hash'),
      version: row.number('version'),
    }
  }
  cleanup(a: Db03Actor, input: Json) {
    const t = a.tenant,
      s = a.space,
      key = id(input, 'resourceKey')
    const row = found(this.db.one('runtime.owned', t, s, key))
    matches(row, input)
    if ('takeover' in input) {
      shape(input, 'requestId', 'resourceKey', 'ownerEpoch', 'expectedRevision', 'cleanupRequest', 'takeover')
      this.access.require(a, 'runtime.reclaim')
      state(
        bool(input, 'takeover') &&
          row.text('owner_kind') === 'cleaning' &&
          row.text('workspace_id') === row.text('holder_id') &&
          row.fields.confirmed_ms == null &&
          id(input, 'cleanupRequest') === row.fields.cleanup_request,
      )
      current(cleanupExpired(row, Date.now()))
      const epoch = row.number('owner_epoch'),
        revision = row.number('rev')
      changed(this.db.update('runtime.handoff', t, s, key, epoch, revision))
      changed(this.db.update('runtime.assumeCleanup', a.actor, t, s, key, epoch))
      this.observation(row, input, 'cleanup_takeover')
      return this.cleanupPlan(row, revision + 1)
    }
    if ('dispatch' in input) {
      shape(input, 'requestId', 'resourceKey', 'ownerEpoch', 'expectedRevision', 'cleanupRequest', 'dispatch')
      state(bool(input, 'dispatch') && !this.dispatched(a, row, input))
      changed(
        this.db.update(
          'runtime.dispatchCleanup',
          Date.now(),
          t,
          s,
          key,
          row.number('owner_epoch'),
          a.actor,
          id(input, 'cleanupRequest'),
        ),
      )
      return { state: 'cleaning', sent: true }
    }
    if (!('terminated' in input)) {
      shape(input, 'requestId', 'resourceKey', 'ownerEpoch', 'expectedRevision', 'reason')
      const reason = choice(input, 'reason', 'expired', 'retire')
      state(
        row.text('owner_kind') === 'custody' &&
          (reason === 'retire' || row.number('hold_until_ms') <= Date.now()),
      )
      this.retire(a, row, id(input, 'requestId'))
      return this.cleanupPlan(row, row.number('rev') + 1)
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
      s = a.space,
      key = id(input, 'resourceKey')
    const r = found(this.db.one('runtime.expired', t, s, key))
    matches(r, input)
    const at = Date.now()
    current(r.number('job_until') <= at || r.number('instance_until') <= at)
    const run = r.text('run_id'),
      kind = r.text('owner_kind')
    changed(this.db.update('runtime.node', t, s, a.actor, at))
    changed(
      this.db.update(
        'runtime.recoverJob',
        Database.id(),
        a.actor,
        at + 120000,
        t,
        s,
        run,
        r.text('job_lease'),
        r.number('job_epoch'),
      ),
    )
    changed(
      this.db.update(
        'runtime.recoverInstance',
        Database.id(),
        a.actor,
        at + 90000,
        t,
        s,
        r.text('instance_id'),
        r.text('instance_lease'),
        r.number('instance_epoch'),
      ),
    )
    const allocated = kind === 'active' || kind === 'cleaning'
    if (kind === 'active') this.retire(a, r, id(input, 'requestId'))
    else {
      changed(this.db.update('runtime.handoff', t, s, key, r.number('owner_epoch'), r.number('rev')))
      if (kind === 'cleaning')
        changed(this.db.update('runtime.assumeCleanup', a.actor, t, s, key, r.number('owner_epoch')))
    }
    if (r.fields.finish_kind == null) changed(this.db.update('runtime.finish', t, s, run, 'abort', at))
    else if (
      r.fields.finish_kind === 'complete' &&
      !this.db.one('runtime.candidate', t, s, r.text('candidate_id'), run)
    )
      changed(this.db.update('runtime.cancel', t, s, run))
    changed(
      this.db.update(
        'runtime.recover',
        a.actor,
        allocated ? 'releasing' : 'pending',
        t,
        s,
        run,
        r.text('node_id'),
        r.text('state'),
      ),
    )
    this.observation(r, input, 'reclaim')
    return plan(a, found(this.db.one('runtime.active', t, s, run)), allocated)
  }
}
