import type { Views } from '../core/public.ts'
import type { RuntimeGrant } from '@mira/contracts/execution'
import { grantSignature } from '@mira/runner/runtime-wire'
import { requiredColumn, Failure, type Db03Actor } from '../core/public.ts'

export function plan(a: Db03Actor, r: Views['RuntimeActiveView'], reuse: boolean) {
  if (!a.node || !/^w-[a-f0-9]{64}$/.test(a.sessionId)) throw Failure.forbidden()
  const body = {
    ticket: {
      jobId: r.job_id,
      runId: r.run_id,
      instanceId: r.instance_id,
      jobLease: r.job_lease,
      instanceLease: r.instance_lease,
      jobEpoch: r.job_epoch,
      instanceEpoch: r.instance_epoch,
      ownerEpoch: r.acquired_epoch,
      writerEpoch: r.issued_writer,
    },
    state: r.state as RuntimeGrant['state'] | 'pending' | 'releasing',
    reuse,
    synthetic: r.synthetic === 1,
    scope: r.scope_hash,
    engine: r.engine as RuntimeGrant['engine'],
    suiteId: r.suite_id as RuntimeGrant['suiteId'],
    revision: r.revision,
    provider: r.provider as RuntimeGrant['provider'],
    workspaceId: r.workspace_id,
    allocationId: r.allocation_id,
    resourceKey: r.resource_key,
    candidateId: r.candidate_id,
    mountId: r.mount_id,
    deadline: r.deadline_ms,
    jobExpiresAt: r.job_until,
    instanceExpiresAt: r.instance_until,
    timeoutSeconds: r.timeout_seconds,
    saveReserveSeconds: r.reserve_seconds,
    idleDestroySeconds: r.idle_seconds,
    ...(reuse ? { providerReceipt: requiredColumn(r.provider_receipt) } : {}),
    ...(r.version !== 0
      ? {
          base: {
            id: requiredColumn(r.copy_id),
            version: r.version,
            digest: requiredColumn(r.digest),
            bytes: requiredColumn(r.size_bytes),
          },
          threadId: requiredColumn(r.thread_id),
          offset: requiredColumn(r.native_offset),
        }
      : {}),
  }
  return { ...body, signature: grantSignature(body, a.sessionId.slice(2)) }
}
