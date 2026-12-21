import type { ResourceFile } from './files.ts'
export type Turn = { role: 'user' | 'assistant'; text: string }
export type ChatRequest = {
  team: string
  id: string
  mode: 'draft' | 'live'
  text: string
  previewDelivery?: 'complete' | 'stream'
  thread?: string
  rev: number
  operation?: { service: string; cap: string; args: Record<string, unknown> }
  confirmed?: boolean
  checkId?: string
  checkRev?: number
}

export type RunPhase =
  | 'workspace'
  | 'ready'
  | 'knowledge'
  | 'tool'
  | 'resource'
  | 'delegate'
  | 'model'
  | 'generating'
  | 'verify'
  | 'release'
export type Activity = { phase: RunPhase; at: number; round?: number; delegated?: boolean }
export type RunEvent =
  | ({ type: 'phase' } & Activity)
  | { type: 'start'; id: string }
  | { type: 'queued'; ahead: number }
  | {
      type: 'context'
      origins?: import('./knowledge.ts').Origin[]
      skills: string[]
      sources: string[]
      evidence?: ResourceFile[]
      collaborators?: ResourceFile[]
    }
  | { type: 'delegate'; name: string; id: string }
  | { type: 'text'; text: string }
  | { type: 'step'; action: import('./execution.ts').ActionSummary }
  | { type: 'hold'; reason: string }
  | {
      type: 'done'
      text: string
      tokens: number
      ms: number
      thread?: string
      passed?: boolean
      verification?: import('./quality.ts').Verification
      policyVerification?: import('./policies.ts').PolicyVerification
      dataVerification?: import('./verification.ts').DataVerification
    }
  | { type: 'error'; message: string; reason?: 'missing-lookup' }
