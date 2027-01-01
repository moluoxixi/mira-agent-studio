import type { BoundStatements } from '../core/public.ts'
import { space, type Actor } from '../core/public.ts'
import { UpgradeStore } from './store.generated.ts'

export class UpgradeTrials {
  readonly #upgradeStore: UpgradeStore

  constructor(db: BoundStatements) {
    this.#upgradeStore = new UpgradeStore(db)
  }

  required(a: Actor, draftId: string) {
    return !!this.#upgradeStore.upgradeTrial({ tenantId: a.tenant, spaceId: space(a), draftId })
  }
}
