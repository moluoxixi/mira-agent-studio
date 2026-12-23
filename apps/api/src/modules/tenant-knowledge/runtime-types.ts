export type NodeGrant = {
  tenant: string
  team: string
  nodeId: string
  leaseMs: number
  suiteIds: string[]
}

export type Ticket = {
  jobId: string
  attempt: number
  runId: string
  instanceId: string
  leaseId: string
  instanceLeaseId: string
  jobEpoch: number
  instanceEpoch: number
}

export type Mount = {
  workspaceId: string
  mountId: string
  copyId: string
  candidateId: string
  writerEpoch: number
  baseVersion: number
  baseDigest: string
  historyHash: string
  requestHash: string
}

export type Save = {
  digest: string
  sizeBytes: number
  historyHash: string
  saveProof: string
}

export type Cleanup = {
  stopProof: string
  detachProof: string
  terminateProof: string
  cleanupProof: string
}
