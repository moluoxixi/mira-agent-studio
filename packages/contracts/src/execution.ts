import type { OperationState } from './operations.ts'

export type Harness = 'dsh' | 'codex' | 'example'
export type ExecutionMode = 'answer' | 'auto' | 'flow'
export type EnvironmentCheckRecord = {
  id: string
  revision: number
  at: number
  run: string
  ms: number
  status: 'done' | 'error' | 'cancelled'
  model: string
  chunks?: number
  tool?: string
}
export type Environment = {
  id: string
  name: string
  engine: Harness
  // Omitted from team-facing views. A stored execution profile must always specify a sandbox.
  sandbox?: 'default' | 'opensandbox' | 'docker'
  steps: number
  enabled: boolean
  revision: number
  checked?: number
  image?: string
  // Any model-directed external operation still requires an independent review.
  enforceAll?: boolean
  allowTools: boolean
  allowExternal: boolean
}
export type StageKind =
  'library' | 'resource' | 'skill' | 'agent' | 'operation' | 'input' | 'memory' | 'file' | 'review'
export type StageStatus =
  | 'review'
  | 'ready'
  | 'running'
  | 'done'
  | 'cancelled'
  | 'pending'
  | 'error'
  | 'uncertain'
  | 'declined'
  | 'expired'
  | 'input'
export type ActionSummary = {
  id: string
  label: string
  kind: StageKind
  status: StageStatus
  at: number
  updated: number
  parent?: string
  automatic?: boolean
  service?: string
  tool?: string
  outcome?: OperationState
  runId?: string
  detail?: string
  remoteId?: string
  remoteStatus?: string
  approvedBy?: string
  approvedAt?: number
  // Only shown to the owner and authorised reviewers.
  arguments?: Record<string, unknown>
  proof?: string
  basis?: string[]
}
export type SandboxMode = 'opensandbox' | 'docker' | 'text'
