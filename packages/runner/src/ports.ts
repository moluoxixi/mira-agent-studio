import type { Model } from '@mira/contracts/models'
import type { Turn } from '@mira/contracts/sessions'
import type { Endpoint } from '@mira/domain/web'
import type { Run } from '@mira/domain/types'

export type Delivery = { dispatch: () => void; confirmed: () => void }
type Generation = {
  model: Model
  system: string
  history: Turn[]
  text: string
  signal: AbortSignal
  emit: (s: string) => void
  endpoint?: Endpoint
  delivery?: Delivery
  usage?: (input: number, output: number) => void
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
