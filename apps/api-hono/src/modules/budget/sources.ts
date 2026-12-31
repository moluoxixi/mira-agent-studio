import type { Access } from '../access/public.ts'
import type { Actor, Views } from '../core/public.ts'

export type BillingSources = {
  grants: {
    basis(tenant: string, id: string): Views['GrantGetView'] | null
    payer(access: Access, consumer: Actor, basis: Views['GrantGetView'] | undefined, now: number): Actor
    pin(producer: Actor, origin: string, basis: Views['GrantGetView']): void
    funding(tenant: string, origin: string): Views['GrantFundingView'] | null
  }
  jobs: {
    attribution(tenant: string, job: string): { agent: string; space: string | null; staffed: boolean }
  }
  staff: { selectedStaff(tenant: string, job: string, space: string): string }
  models: { unbilledLimit(tenant: string, origin: string, producer: string, purpose: string): number | null }
  knowledge: {
    unresolved(tenant: string, origin: string, producer: string, space: string, purpose: string): boolean
  }
}
