import { randomUUID } from 'node:crypto'
import { existsSync } from 'node:fs'
import { DatabaseSync, type StatementSync, type SQLOutputValue } from 'node:sqlite'
import { absolute, configure, type Db03Config } from './config.ts'
import { Failure, hash, type Env, type Json, type SqlValue } from './input.ts'
import { Lease, identity, realFile } from './lease.ts'
import { initialize, install, loadPlan } from './migrations.ts'
import { Witness } from './witness.ts'

export class Row {
  readonly fields: Record<string, SqlValue>
  constructor(values: Record<string, SQLOutputValue>) {
    this.fields = Object.fromEntries(
      Object.entries(values).map(([key, value]) => [key, typeof value === 'bigint' ? Number(value) : value]),
    )
  }
  text(name: string) {
    const value = this.fields[name]
    if (typeof value !== 'string') throw Failure.unavailable()
    return value
  }
  number(name: string) {
    const value = this.fields[name]
    if (typeof value !== 'number' || !Number.isSafeInteger(value)) throw Failure.unavailable()
    return value
  }
  bytes(name: string) {
    const value = this.fields[name]
    if (!(value instanceof Uint8Array)) throw Failure.unavailable()
    return Buffer.from(value)
  }
}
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

export class Database {
  readonly config: Db03Config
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
    config: Db03Config,
    sql: Map<string, string>,
  ) {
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
  static open(env: Env) {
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
      let create = fresh
      if (!fresh && access) {
        const writer = db.one('installation')
        if (writer?.text('backend') !== 'hono' || writer.text('verifier_ref') !== config.verifier)
          throw Failure.unavailable()
        create = !writer.text('capabilities').split(',').includes('access')
        if (create) Witness.location(file, config, true)
        else {
          witness = new Witness(file, config, false)
          witness.verify(db)
        }
      }
      db.epoch = install(store, plan, config, fresh)
      if (access && create) {
        witness = new Witness(file, config, true)
        witness.verify(db)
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
    if (!deny) this.witness?.verify(this)
    this.change = ''
    this.journal = this.witness?.journaling ? [] : undefined
    this.after = []
    this.rollback = []
    this.store.exec('BEGIN IMMEDIATE')
    let committed = false
    try {
      const active = this.one('installation')
      if (
        active?.text('backend') !== 'hono' ||
        active.number('format_no') !== 3 ||
        active.number('writer_epoch') !== this.epoch ||
        active.text('verifier_ref') !== this.config.verifier ||
        active.text('state') !== 'serving'
      )
        throw Failure.unavailable()
      const result = work()
      if (result && typeof (result as { then?: unknown }).then === 'function') throw Failure.unavailable()
      const cut = this.witness && this.change ? this.witness.record(this, this.change, deny) : undefined
      if (cut && this.journal) {
        const steps = this.journal
        this.journal = undefined
        this.witness!.stage(this, cut, steps)
      }
      this.store.exec('COMMIT')
      committed = true
      if (cut) this.witness!.publish(this, cut)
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
  private statement(name: string, count: number) {
    const sql = this.sql.get(name)
    if (!sql || (sql.match(/\?/g)?.length ?? 0) !== count) throw Failure.unavailable()
    let result = this.prepared.get(name)
    if (!result) {
      result = this.store.prepare(sql)
      this.prepared.set(name, result)
    }
    return result
  }
  update(name: string, ...values: SqlValue[]) {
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
  all(name: string, ...values: SqlValue[]) {
    return this.statement(name, values.length)
      .all(...values.map(bind))
      .map((value) => new Row(value))
  }
  one(name: string, ...values: SqlValue[]) {
    const rows = this.all(name, ...values)
    if (rows.length > 1) throw Failure.unavailable()
    return rows[0] ?? null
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
