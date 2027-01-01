import type { ResourceCommand } from './operations.ts'

/** DB03 node protocol. Versions are pinned in a signed grant and never inherited from the legacy sandbox. */
type RuntimeTicket = {
  jobId: string
  runId: string
  instanceId: string
  jobLease: string
  instanceLease: string
  jobEpoch: number
  instanceEpoch: number
  ownerEpoch: number
  writerEpoch: number
}
export type RuntimeGrant = {
  ticket: RuntimeTicket
  state: 'creating' | 'allocated'
  reuse: boolean
  synthetic: boolean
  scope: string
  engine: 'codex' | 'dsh'
  suiteId: 'E1' | 'E2' | 'E3' | 'E4'
  revision: number
  provider: 'fast' | 'aliyun'
  workspaceId: string
  allocationId: string
  resourceKey: string
  candidateId: string
  mountId: string
  deadline: number
  jobExpiresAt: number
  instanceExpiresAt: number
  timeoutSeconds: number
  saveReserveSeconds: number
  idleDestroySeconds: number
  providerReceipt?: string
  base?: { id: string; version: number; digest: string; bytes: number }
  threadId?: string
  offset?: number
  signature: string
}

/** An expired run transfers only reconciliation and cleanup rights. */
export type RuntimeReclaim = {
  requestId: string
  resourceKey: string
  ownerEpoch: number
  expectedRevision: number
}
export type RuntimeReclaimPlan = Omit<RuntimeGrant, 'state'> & {
  state: 'pending' | 'releasing'
}
/** Independent, one-shot retirement of an already detached synthetic cloud allocation. */
export type RuntimeCleanup = RuntimeReclaim & {
  reason: 'expired' | 'retire'
}
export type RuntimeCleanupPlan = {
  state: 'cleaning'
  resourceKey: string
  revision: number
  ownerEpoch: number
  allocationId: string
  providerReceipt: string
  expiresAt: number
  scope: string
  version: number
}

// A local recheck is requested by the operator. Only the node receipts can finish it.
export type RuntimeRecheck = 'none' | 'create' | 'running' | 'restore' | 'ready' | 'blocked'
export type RuntimeCheckRequest = ResourceCommand & {
  suiteId: 'E3' | 'E4'
  expectedRevision: number
  expectedSequence: number
  expectedCheck: number
  phase: 'create' | 'restore'
}
export type RuntimeCheckReceipt = {
  jobId: string
  suiteId: RuntimeCheckRequest['suiteId']
  revision: number
  sequence: number
  checkNo: number
  phase: RuntimeCheckRequest['phase']
}
