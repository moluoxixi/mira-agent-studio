import { readFileSync } from 'node:fs'
import { isAbsolute } from 'node:path'
import { type Deployment, Failure, id, parseObject, positive, requireThat, shape } from './access.ts'
import type { Cleanup, Mount, NodeGrant, Save, Ticket } from './runtime-types.ts'

export function grant(config: Deployment, header: string | undefined): NodeGrant {
  const file = process.env.MIRA_RUNTIME_CONFIG
  requireThat(file && isAbsolute(file), 'CAPABILITY_UNAVAILABLE')
  try {
    const raw = parseObject(readFileSync(file))
    shape(raw, 'version', 'mode', 'tenant', 'team', 'nodeId', 'tokenEnv', 'leaseMs', 'suiteIds')
    const leaseMs = positive(raw.leaseMs)
    requireThat(
      raw.version === 1 &&
        raw.mode === 'rehearsal' &&
        leaseMs >= 1000 &&
        leaseMs <= 300000 &&
        Array.isArray(raw.suiteIds) &&
        raw.suiteIds.length <= 64,
    )
    const suiteIds = raw.suiteIds.map((v) => id(v)).sort()
    requireThat(new Set(suiteIds).size === suiteIds.length)
    config.authorizeNode(header, id(raw.tokenEnv))
    return {
      tenant: id(raw.tenant, true),
      team: id(raw.team, true),
      nodeId: id(raw.nodeId),
      leaseMs,
      suiteIds,
    }
  } catch (error) {
    if (error instanceof Failure && error.code === 'UNAUTHENTICATED') throw error
    throw new Failure('CAPABILITY_UNAVAILABLE')
  }
}
export function ticket(v: unknown): Ticket {
  shape(
    v,
    'jobId',
    'attempt',
    'runId',
    'instanceId',
    'leaseId',
    'instanceLeaseId',
    'jobEpoch',
    'instanceEpoch',
  )
  return {
    jobId: id(v.jobId),
    attempt: positive(v.attempt),
    runId: id(v.runId),
    instanceId: id(v.instanceId),
    leaseId: id(v.leaseId),
    instanceLeaseId: id(v.instanceLeaseId),
    jobEpoch: positive(v.jobEpoch),
    instanceEpoch: positive(v.instanceEpoch),
  }
}
export function digest(v: unknown): string {
  requireThat(typeof v === 'string' && /^[a-f0-9]{64}$/.test(v))
  return v
}
export function mount(v: unknown): Mount {
  shape(
    v,
    'workspaceId',
    'mountId',
    'copyId',
    'candidateId',
    'writerEpoch',
    'baseVersion',
    'baseDigest',
    'historyHash',
    'requestHash',
  )
  const baseVersion = v.baseVersion === 0 ? 0 : positive(v.baseVersion)
  return {
    workspaceId: id(v.workspaceId),
    mountId: id(v.mountId),
    copyId: v.copyId === '' ? '' : id(v.copyId),
    candidateId: id(v.candidateId),
    writerEpoch: positive(v.writerEpoch),
    baseVersion,
    baseDigest: v.baseDigest === '' ? '' : digest(v.baseDigest),
    historyHash: v.historyHash === '' ? '' : digest(v.historyHash),
    requestHash: digest(v.requestHash),
  }
}
export function saved(v: unknown): Save {
  shape(v, 'ticket', 'digest', 'sizeBytes', 'historyHash', 'saveProof')
  return {
    digest: digest(v.digest),
    sizeBytes: positive(v.sizeBytes),
    historyHash: digest(v.historyHash),
    saveProof: digest(v.saveProof),
  }
}
export function cleanup(v: unknown): Cleanup {
  shape(v, 'ticket', 'stopProof', 'detachProof', 'terminateProof', 'cleanupProof')
  return {
    stopProof: digest(v.stopProof),
    detachProof: digest(v.detachProof),
    terminateProof: digest(v.terminateProof),
    cleanupProof: digest(v.cleanupProof),
  }
}
