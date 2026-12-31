import type { BoundStatements } from '../core/public.ts'
import { IntakeStore } from './store.generated.ts'

export class IntakeHistory {
  readonly #intakeStore: IntakeStore

  constructor(db: BoundStatements) {
    this.#intakeStore = new IntakeStore(db)
  }

  files(q: Readonly<{ tenantId: string; createdMs: number }>) {
    return this.#intakeStore.recoveryIntakeFiles(q)
  }
}
