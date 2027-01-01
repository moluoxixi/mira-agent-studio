import type { Views } from '../core/public.ts'
import { type Actor } from '../core/public.ts'

/** Work queue and approval evidence used during order processing. */
export type OrderSources = {
  intents: {
    capture(a: Actor, call: string, intent: string, order: string, expires: number): void
    pending(a: Actor, call: string, intent: string, now: number): string | null
  }
  work: {
    basis(tenant: string, job: string): string
    inbox(
      q: Readonly<{ tenantId: string; spaceId: string; actor: string; dueMs: number }>,
    ): Views['EnterpriseTodoView'][]
    readyCalls(
      q: Readonly<{ tenantId: string; spaceId: string; actor: string; jobIds: string }>,
    ): Views['JobReadyCallsView'][]
  }
}
