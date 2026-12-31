import type { ControlConfig } from './config.ts'
import { Database } from './database.ts'
import { asObject, Failure, found, hash, sha256 } from './input.ts'
import type { BoundStatements } from './statements.ts'
import { CoreStore } from './store.generated.ts'

export class SealedContent {
  readonly #records: CoreStore
  private readonly config: ControlConfig

  constructor(db: BoundStatements, config: ControlConfig) {
    this.#records = new CoreStore(db)
    this.config = config
  }
  store(tenant: string, purpose: string, value: object) {
    if (!purpose.trim()) throw Failure.invalid()
    const id = Database.id()
    const bytes = Buffer.from(JSON.stringify(asObject(value)))
    const payload = this.config.secrets.seal(hash('content', tenant, purpose, id), bytes)
    if (
      this.#records.corePut({
        tenantId: tenant,
        contentId: id,
        purpose,
        digest: sha256(bytes),
        payload,
        createdMs: Date.now(),
      }) !== 1
    )
      throw Failure.unavailable()
    return id
  }
  load(tenant: string, purpose: string, id: string) {
    const row = found(this.#records.coreGet({ tenantId: tenant, purpose, contentId: id }))
    return this.config.secrets.open(hash('content', tenant, purpose, id), row.payload, row.digest)
  }
}
