import type { BoundStatements } from '../core/public.ts'
import { BudgetStore } from './store.generated.ts'

export class BudgetHistory {
  readonly #budgetStore: BudgetStore

  constructor(db: BoundStatements) {
    this.#budgetStore = new BudgetStore(db)
  }

  charge(q: Readonly<{ tenantId: string; originKey: string }>) {
    return this.#budgetStore.budgetCall(q)
  }
}
