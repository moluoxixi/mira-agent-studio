import type { RuntimeGrant } from '@mira/contracts/execution'
import { grantSignature } from '@mira/runner/runtime-wire'
import { Failure, type Db03Actor, type Row } from '../core/public.ts'

export function plan(a: Db03Actor, r: Row, reuse: boolean) {
  if (!a.node || !/^w-[a-f0-9]{64}$/.test(a.sessionId)) throw Failure.forbidden()
  const body = {
    ticket: {
      jobId: r.text('job_id'),
      runId: r.text('run_id'),
      instanceId: r.text('instance_id'),
      jobLease: r.text('job_lease'),
      instanceLease: r.text('instance_lease'),
      jobEpoch: r.number('job_epoch'),
      instanceEpoch: r.number('instance_epoch'),
      ownerEpoch: r.number('acquired_epoch'),
      writerEpoch: r.number('issued_writer'),
    },
    state: r.text('state') as RuntimeGrant['state'] | 'pending' | 'releasing',
    reuse,
    synthetic: r.number('synthetic') === 1,
    scope: r.text('scope_hash'),
    engine: r.text('engine') as RuntimeGrant['engine'],
    suiteId: r.text('suite_id') as RuntimeGrant['suiteId'],
    revision: r.number('revision'),
    provider: r.text('provider') as RuntimeGrant['provider'],
    workspaceId: r.text('workspace_id'),
    allocationId: r.text('allocation_id'),
    resourceKey: r.text('resource_key'),
    candidateId: r.text('candidate_id'),
    mountId: r.text('mount_id'),
    deadline: r.number('deadline_ms'),
    jobExpiresAt: r.number('job_until'),
    instanceExpiresAt: r.number('instance_until'),
    timeoutSeconds: r.number('timeout_seconds'),
    saveReserveSeconds: r.number('reserve_seconds'),
    idleDestroySeconds: r.number('idle_seconds'),
    ...(reuse ? { providerReceipt: r.text('provider_receipt') } : {}),
    ...(r.number('version') !== 0
      ? {
          base: {
            id: r.text('copy_id'),
            version: r.number('version'),
            digest: r.text('digest'),
            bytes: r.number('size_bytes'),
          },
          threadId: r.text('thread_id'),
          offset: r.number('native_offset'),
        }
      : {}),
  }
  return { ...body, signature: grantSignature(body, a.sessionId.slice(2)) }
}
