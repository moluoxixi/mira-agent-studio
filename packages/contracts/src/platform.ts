import type { SandboxMode } from './execution.ts'

export type SandboxInfo = {
  workers?: { total: number; online: number }
  warm?: { idle: number; preparing: number; hits: number; min: number; max: number; deferred: boolean }
  mode: SandboxMode
  active: number
  cleanup?: number
  limit: number
  online: boolean
  problem?: string
}
