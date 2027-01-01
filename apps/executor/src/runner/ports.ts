import type { Run } from './execution.ts'

type Model = {
  id: string
  name: string
  provider: 'local' | 'responses' | 'chat'
  free?: boolean
  inputPrice?: number
  outputPrice?: number
  ready: boolean
  context: number
}
type Turn = { role: 'user' | 'assistant'; text: string }
type Generation = {
  model: Model
  system: string
  history: Turn[]
  text: string
  signal: AbortSignal
  emit: (s: string) => void
}
export type Generate = (g: Generation) => Promise<{ text: string; tokens: number }>

// The host supplies fenced writes. A runner never acquires a business database.
export interface ExecutionOwner {
  readonly owner: string
  readonly epoch: number
  readonly attempt: number
  verify(): void
  transfer(run: string): Promise<void>
}

export interface CleanupJournal {
  pendingCleanup(): Run[]
  confirmCleanup(rows: Run[], pending: Set<string>): void
  control?: { flush(): Promise<void> }
}
