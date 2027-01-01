import { lstatSync, mkdirSync, rmdirSync } from 'node:fs'
import { dirname, resolve } from 'node:path'
import type { Views } from '../core/public.ts'
import { Database, Failure, changed, found, hash, id, type Actor } from '../core/public.ts'
import { RuntimePart, consumer, state, type RuntimeService } from './service.ts'
import { RuntimeStore } from './store.generated.ts'

// Empty one-off working directories, never handed to a remote process or client.
export class Isolation extends RuntimePart {
  readonly #runtimeStore = new RuntimeStore(this.db)
  constructor(runtime: RuntimeService) {
    super(runtime)
    if (!this.access.rehearsal()) return
    for (const tenant of this.access.config.tenants) {
      const t = id(tenant, 'tenant')
      for (const r of this.#runtimeStore.runtimeOutstanding({ tenantId: t })) {
        this.schedule(t, r.space_id, r.run_id, r.file_key, r.expires_ms)
      }
    }
  }

  private path(run: string) {
    if (!/^[a-f0-9-]{36}$/.test(run)) throw Failure.invalid()
    const file = this.db.config.environment.MIRA_PLATFORM_DB
    if (!file) throw Failure.unavailable()
    return resolve(dirname(file), '.mira-isolated-' + run)
  }

  private key(path: string) {
    const stat = lstatSync(path, { bigint: true })
    if (!stat.isDirectory() || (stat.mode & 0o077n) !== 0n) throw Failure.unavailable()
    return hash(String(stat.dev), String(stat.ino))
  }

  open(
    a: Actor,
    s: string,
    origin: string,
    env: string,
    purpose: string,
    suite: Views['RuntimeLatestView'],
    usage?: { agent?: string; basisId?: string; jobId?: string },
  ) {
    if (!origin.trim() || origin.length > 256 || !['trial', 'edit', 'delegate'].includes(purpose))
      throw Failure.invalid()
    const t = a.tenant,
      source = hash(a.space ?? '', origin),
      now = Date.now()
    const prior = this.#runtimeStore.runtimePriorIsolation({
      tenantId: t,
      spaceId: s,
      ownerId: a.actor,
      originHash: source,
    })
    if (prior) {
      state(
        env === prior.environment_id &&
          purpose === prior.purpose &&
          prior.expires_ms > now &&
          prior.outcome == null,
      )
      return prior.run_id
    }
    if (found(this.#runtimeStore.runtimeOccupied({ tenantId: t })).n >= 8)
      throw new Failure(429, 'RUNTIME_CAPACITY')
    const expires = Math.min(suite.expires_ms, now + 1000 * suite.timeout_seconds)
    state(expires > now + suite.reserve_seconds * 1000)
    const run = Database.id()
    this.budget.reserve(a, run, 'runtime.' + purpose, 100, usage)
    const root = this.path(run)
    let key: string
    try {
      mkdirSync(root, { mode: 0o700 })
      key = this.key(root)
    } catch {
      throw Failure.unavailable()
    }
    this.db.afterRollback(() => this.remove(run, key))
    this.schedule(t, s, run, key, expires)
    changed(
      this.#runtimeStore.runtimeIsolate({
        tenantId: t,
        spaceId: s,
        runId: run,
        ownerId: a.actor,
        originHash: source,
        purpose,
        environmentId: env,
        fileKey: key,
        consumerSpace: a.space,
        expiresMs: expires,
      }),
    )
    this.budget.sent(a, run)
    return run
  }

  private remove(run: string, key: string) {
    const root = this.path(run)
    try {
      if (this.key(root) !== key) throw Failure.unavailable()
      rmdirSync(root)
    } catch (error) {
      // An already removed directory is possible after a rollback during settlement.
      if ((error as NodeJS.ErrnoException).code !== 'ENOENT') throw Failure.unavailable()
    }
  }

  close(a: Actor, run: string, success: boolean) {
    const row = found(this.#runtimeStore.runtimeByOwner({ tenantId: a.tenant, ownerId: a.actor, runId: run }))
    if (consumer(row) !== a.space) throw Failure.invisible()
    if (row.outcome != null) {
      state(success === (row.outcome === 'done'))
      return
    }
    if (success) state(row.expires_ms > Date.now())
    this.remove(run, row.file_key)
    changed(
      this.#runtimeStore.runtimeCleaned({
        outcome: success ? 'done' : 'aborted',
        cleanedMs: Date.now(),
        tenantId: a.tenant,
        spaceId: row.space_id,
        runId: run,
      }),
    )
    this.budget.settle(a, run, 60)
  }

  private schedule(t: string, s: string, run: string, key: string, expires: number) {
    setTimeout(
      () => {
        try {
          this.db.transaction(() => {
            const row = this.#runtimeStore.runtimeIsolation({ tenantId: t, spaceId: s, runId: run })
            if (!row) this.remove(run, key)
            else if (row.outcome == null) {
              if (Date.now() < expires) this.schedule(t, s, run, key, expires)
              else
                this.close(
                  {
                    tenant: t,
                    actor: row.owner_id,
                    space: consumer(row),
                    sessionId: '',
                    identityEpoch: 0,
                    node: false,
                  },
                  run,
                  false,
                )
            }
          })
        } catch {
          // A failed cleanup stays outstanding for the next startup.
        }
      },
      Math.max(0, expires - Date.now()),
    ).unref()
  }
}
