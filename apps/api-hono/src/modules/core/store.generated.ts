// Generated from spec/control/domains/*/queries.json by db03-manifest.mjs. Do not edit.
import type { BoundStatements } from './statements.ts'

const views = {
  InstallationView: { installation_id: 'text', backend: 'text', format_no: 'int', dialect: 'text', verifier_ref: 'text', state: 'text', writer_epoch: 'int', recovery_point: 'int', capabilities: 'text', baseline: 'text', installed_ms: 'int' },
  CoreGetView: { payload: 'blob', digest: 'text' },
} as const

export class CoreStore {
  readonly #db: BoundStatements
  constructor(db: BoundStatements) { this.#db = db }
  installation() {
    return this.#db.readBound('installation', '', [], views.InstallationView)
  }
  coreInstall(q: Readonly<{ installationId: string, verifierRef: string, capabilities: string, baseline: string, installedMs: number }>) {
    return this.#db.writeBound('core.install', 'installation text text text int', [q.installationId, q.verifierRef, q.capabilities, q.baseline, q.installedMs])
  }
  coreInstallHono(q: Readonly<{ installationId: string, verifierRef: string, capabilities: string, baseline: string, installedMs: number }>) {
    return this.#db.writeBound('core.installHono', 'installation text text text int', [q.installationId, q.verifierRef, q.capabilities, q.baseline, q.installedMs])
  }
  coreReopen(q: Readonly<{ baseline: string, capabilities: string, installationId: string, writerEpoch: number }>) {
    return this.#db.writeBound('core.reopen', 'text text installation int', [q.baseline, q.capabilities, q.installationId, q.writerEpoch])
  }
  coreTenant(q: Readonly<{ tenantId: string }>) {
    return this.#db.writeBound('core.tenant', 'tenant', [q.tenantId])
  }
  corePut(q: Readonly<{ tenantId: string, contentId: string, purpose: string, digest: string, payload: Uint8Array, createdMs: number }>) {
    return this.#db.writeBound('core.put', 'tenant text text text blob int', [q.tenantId, q.contentId, q.purpose, q.digest, q.payload, q.createdMs])
  }
  coreGet(q: Readonly<{ tenantId: string, purpose: string, contentId: string }>) {
    return this.#db.readBound('core.get', 'tenant text text', [q.tenantId, q.purpose, q.contentId], views.CoreGetView)
  }
}
