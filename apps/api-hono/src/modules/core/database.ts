import { AsyncLocalStorage } from 'node:async_hooks'
import { randomUUID } from 'node:crypto'
import { existsSync } from 'node:fs'
import { DatabaseSync, type SQLOutputValue, type StatementSync } from 'node:sqlite'
import { absolute, configure, type ControlConfig } from './config.ts'
import { Failure, hash, type Env, type Json, type SqlValue } from './input.ts'
import { Lease, identity, realFile } from './lease.ts'
import { initialize, install, loadPlan } from './migrations.ts'
import type { BoundStatements, Fields, Projection } from './statements.ts'
import { CoreStore } from './store.generated.ts'
import { Witness, type RecoveryJournal } from './witness.ts'

function bind(value: SqlValue) {
  if (value === null || typeof value === 'string' || value instanceof Uint8Array) return value
  if (typeof value !== 'number' || !Number.isSafeInteger(value)) throw Failure.invalid()
  return BigInt(value)
}
function encoded(value: SqlValue) {
  if (value instanceof Uint8Array) return { bytes: Buffer.from(value).toString('base64') }
  if (typeof value === 'number') return { integer: String(value) }
  return value
}

function project<T extends Fields>(row: Record<string, SQLOutputValue>, fields: T): Projection<T> {
  if (Object.keys(row).length !== Object.keys(fields).length) throw Failure.unavailable()
  for (const [key, type] of Object.entries(fields)) {
    const value = row[key]
    if (value === null && type.endsWith('?')) continue
    if (type.startsWith('text') && typeof value === 'string') continue
    if (type.startsWith('blob') && value instanceof Uint8Array) {
      row[key] = Buffer.from(value)
      continue
    }
    if (type.startsWith('int') && typeof value === 'bigint' && Number.isSafeInteger(Number(value))) {
      row[key] = Number(value)
      continue
    }
    throw Failure.unavailable()
  }
  return Object.freeze(row) as Projection<T>
}

export class Database implements BoundStatements {
  private readonly tenants: ReadonlySet<unknown>
  readonly config: ControlConfig
  private readonly store: DatabaseSync
  private readonly lease: Lease
  private readonly file: string
  private readonly fileKey: string
  private readonly sql: Map<string, string>
  private readonly prepared = new Map<string, StatementSync>()
  private witness?: Witness
  private epoch = 0
  private closed = false
  private change = ''
  private journal?: Json[]
  private after: (() => void)[] = []
  private rollback: (() => void)[] = []

  private constructor(
    store: DatabaseSync,
    lease: Lease,
    file: string,
    config: ControlConfig,
    sql: Map<string, string>,
  ) {
    this.tenants = new Set(config.tenants.map((item) => item.tenant))
    this.store = store
    this.lease = lease
    this.file = file
    this.fileKey = identity(file)
    this.config = config
    this.sql = sql
  }
  static id(): string {
    return randomUUID()
  }
  static open(openJournal: (db: BoundStatements, installation: string) => RecoveryJournal, env: Env) {
    const config = configure(env)
    const plan = loadPlan(config)
    const file = realFile(absolute(env.MIRA_PLATFORM_DB))
    const lock = new Lease(file)
    let store: DatabaseSync | undefined
    let witness: Witness | undefined
    try {
      const fresh = !existsSync(file)
      const access = config.capabilities.has('access')
      if (!fresh) identity(file)
      if (fresh && access) Witness.location(file, config, true)
      store = new DatabaseSync(file)
      initialize(store)
      const db = new Database(store, lock, file, config, plan.statements)
      const core = new CoreStore(db)
      let create = fresh
      if (!fresh && access) {
        const writer = core.installation()
        if (writer?.backend !== 'hono' || writer.verifier_ref !== config.verifier) throw Failure.unavailable()
        create = !writer.capabilities.split(',').includes('access')
        if (create) Witness.location(file, config, true)
        else {
          witness = new Witness(file, config, false, core, openJournal(db, config.installationId))
          witness.verify()
        }
      }
      db.epoch = install(store, plan, config, fresh, core)
      if (access && create) {
        witness = new Witness(file, config, true, core, openJournal(db, config.installationId))
        witness.verify()
      }
      db.witness = witness
      return db
    } catch (error) {
      try {
        witness?.close()
      } finally {
        try {
          store?.close()
        } finally {
          lock.release()
        }
      }
      throw error
    }
  }
  checkpoint() {
    const row = new CoreStore(this).installation()
    if (!row) throw Failure.unavailable()
    return { recovery_point: row.recovery_point, writer_epoch: row.writer_epoch }
  }
  enabled(domain: string) {
    return this.config.capabilities.has(domain)
  }
  inTransaction() {
    return !this.closed && this.store.isTransaction
  }
  requireRecovery() {
    if (!this.witness) throw Failure.unavailable()
    this.witness.requireRecovery()
  }
  afterRejection(work: () => void) {
    if (!this.inTransaction() || !this.witness) throw Failure.unavailable()
    this.after.push(work)
  }
  afterRollback(work: () => void) {
    if (!this.inTransaction()) throw Failure.unavailable()
    this.rollback.push(work)
  }
  transaction<T>(work: () => T): T {
    return this.commit(work, false)
  }
  deny<T>(work: () => T): T {
    return this.commit(work, true)
  }
  private commit<T>(work: () => T, deny: boolean): T {
    if (this.closed || this.inTransaction()) throw Failure.unavailable()
    this.lease.verify()
    if (identity(this.file) !== this.fileKey) throw Failure.unavailable()
    if (!deny) this.witness?.verify()
    this.change = ''
    this.journal = this.witness?.journaling ? [] : undefined
    this.after = []
    this.rollback = []
    this.store.exec('BEGIN IMMEDIATE')
    let committed = false
    try {
      const active = new CoreStore(this).installation()
      if (
        active?.backend !== 'hono' ||
        active.format_no !== 3 ||
        active.writer_epoch !== this.epoch ||
        active.verifier_ref !== this.config.verifier ||
        active.state !== 'serving'
      )
        throw Failure.unavailable()
      const result = work()
      if (result && typeof (result as { then?: unknown }).then === 'function') throw Failure.unavailable()
      const cut = this.witness && this.change ? this.witness.record(this.change, deny) : undefined
      if (cut && this.journal) {
        const steps = this.journal
        this.journal = undefined
        this.witness!.stage(cut, steps)
      }
      this.store.exec('COMMIT')
      committed = true
      if (cut) this.witness!.publish(cut)
      return result
    } catch (error) {
      if (!committed) {
        if (this.store.isTransaction) this.store.exec('ROLLBACK')
        const callbacks = this.after
        const failures: unknown[] = []
        for (const action of this.rollback.reverse()) {
          try {
            action()
          } catch (failure) {
            failures.push(failure)
          }
        }
        if (callbacks.length)
          this.transaction(() => {
            for (const callback of callbacks) callback()
          })
        if (failures.length) throw new AggregateError([error, ...failures], 'ROLLBACK_CLEANUP_FAILED')
      }
      throw error
    } finally {
      this.journal = undefined
      this.after = []
      this.rollback = []
    }
  }
  private readonly counters = new AsyncLocalStorage<{ queries: number }>()

  measure<T>(counter: { queries: number }, work: () => T): T {
    return this.counters.run(counter, work)
  }

  private statement(name: string, count: number) {
    const counter = this.counters.getStore()
    if (counter) counter.queries++
    const sql = this.sql.get(name)
    if (!sql || (sql.match(/\?/g)?.length ?? 0) !== count) throw Failure.unavailable()
    let result = this.prepared.get(name)
    if (!result) {
      result = this.store.prepare(sql)
      this.prepared.set(name, result)
    }
    return result
  }
  private validate(signature: string, values: SqlValue[]) {
    if (!signature && !values.length) return
    const types = signature.split(' ')
    if (types.length !== values.length) throw Failure.unavailable()
    for (const [i, type] of types.entries()) {
      const value = values[i]
      if (value === null && type.endsWith('?')) continue
      if (type === 'tenant' && typeof value === 'string' && value.trim() && this.tenants.has(value)) continue
      if (type === 'installation' && this.config.installationId === value) continue
      if (
        type === 'limit' &&
        typeof value === 'number' &&
        value > 0 &&
        value <= 101 &&
        Number.isSafeInteger(value)
      )
        continue
      if (type.startsWith('text') && typeof value === 'string') continue
      if (type.startsWith('blob') && value instanceof Uint8Array) continue
      if (type.startsWith('int') && Number.isSafeInteger(value)) continue
      throw Failure.invalid()
    }
  }
  readBound<T extends Fields>(name: string, signature: string, values: SqlValue[], fields: T) {
    this.validate(signature, values)
    const statement = this.statement(name, values.length)
    statement.setReadBigInts(true)
    let result: Projection<T> | null = null
    for (const row of statement.iterate(...values.map(bind))) {
      if (result) throw Failure.unavailable()
      result = project(row, fields)
    }
    return result
  }
  listBound<T extends Fields>(name: string, signature: string, values: SqlValue[], fields: T) {
    this.validate(signature, values)
    const statement = this.statement(name, values.length)
    statement.setReadBigInts(true)
    const result: Projection<T>[] = []
    for (const row of statement.iterate(...values.map(bind))) {
      if (result.length === 10_000) throw Failure.unavailable()
      result.push(project(row, fields))
    }
    return result
  }
  writeBound(name: string, signature: string, values: SqlValue[]) {
    this.validate(signature, values)
    if (!this.inTransaction()) throw Failure.unavailable()
    const written = Number(this.statement(name, values.length).run(...values.map(bind)).changes)
    if (written && this.witness) {
      const raw = values.map((value) =>
        value instanceof Uint8Array ? Buffer.from(value).toString('base64') : value,
      )
      this.change = hash(this.change, name, hash(JSON.stringify(raw)))
      this.journal?.push({
        statement: name,
        digest: hash(this.sql.get(name)!),
        written,
        args: values.map(encoded),
      })
    }
    return written
  }
  close() {
    if (this.closed) return
    this.closed = true
    try {
      this.witness?.close()
    } finally {
      try {
        this.store.close()
      } finally {
        this.lease.release()
      }
    }
  }
}
