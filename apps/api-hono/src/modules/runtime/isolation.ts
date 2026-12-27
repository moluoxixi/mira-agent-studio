import { lstatSync, mkdirSync, rmdirSync } from 'node:fs'
import { dirname, resolve } from 'node:path'
import { Database, Failure, changed, found, hash, id, type Db03Actor, type Row } from '../core/public.ts'
import { RuntimePart, consumer, state, type RuntimeService } from './service.ts'

// Empty one-off working directories, never handed to a remote process or client.
export class Isolation extends RuntimePart {
  constructor(runtime: RuntimeService) {
    super(runtime)
    if (!this.access.rehearsal()) return
    for (const tenant of this.access.config.tenants) {
      const t = id(tenant, 'tenant')
      for (const r of this.db.all('runtime.outstanding', t)) {
        this.schedule(t, r.text('space_id'), r.text('run_id'), r.text('file_key'), r.number('expires_ms'))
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
    a: Db03Actor,
    s: string,
    origin: string,
    env: string,
    purpose: string,
    suite: Row,
    usage?: { agent?: string; basisId?: string; jobId?: string },
  ) {
    if (!origin.trim() || origin.length > 256 || !['trial', 'edit', 'delegate'].includes(purpose))
      throw Failure.invalid()
    const t = a.tenant,
      source = hash(a.space ?? '', origin),
      now = Date.now()
    const prior = this.db.one('runtime.priorIsolation', t, s, a.actor, source)
    if (prior) {
      state(
        env === prior.text('environment_id') &&
          purpose === prior.text('purpose') &&
          prior.number('expires_ms') > now &&
          prior.fields.outcome == null,
      )
      return prior.text('run_id')
    }
    if (found(this.db.one('runtime.occupied', t)).number('n') >= 8) throw new Failure(429, 'RUNTIME_CAPACITY')
    const expires = Math.min(suite.number('expires_ms'), now + 1000 * suite.number('timeout_seconds'))
    state(expires > now + suite.number('reserve_seconds') * 1000)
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
      this.db.update('runtime.isolate', t, s, run, a.actor, source, purpose, env, key, a.space, expires),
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

  close(a: Db03Actor, run: string, success: boolean) {
    const row = found(this.db.one('runtime.byOwner', a.tenant, a.actor, run))
    if (consumer(row) !== a.space) throw Failure.invisible()
    if (row.fields.outcome != null) {
      state(success === (row.text('outcome') === 'done'))
      return
    }
    if (success) state(row.number('expires_ms') > Date.now())
    this.remove(run, row.text('file_key'))
    changed(
      this.db.update(
        'runtime.cleaned',
        success ? 'done' : 'aborted',
        Date.now(),
        a.tenant,
        row.text('space_id'),
        run,
      ),
    )
    this.budget.settle(a, run, 60)
  }

  private schedule(t: string, s: string, run: string, key: string, expires: number) {
    setTimeout(
      () => {
        try {
          this.db.transaction(() => {
            const row = this.db.one('runtime.isolation', t, s, run)
            if (!row) this.remove(run, key)
            else if (row.fields.outcome == null) {
              if (Date.now() < expires) this.schedule(t, s, run, key, expires)
              else
                this.close(
                  {
                    tenant: t,
                    actor: row.text('owner_id'),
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
