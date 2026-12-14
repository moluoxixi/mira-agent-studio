// Store: initRecovery(db) before loading or mirroring PostgreSQL rows.
// In Store.atomic: const result = withRecoveryLedger(this.db,fn) before COMMIT.
// In Store.write(team): trackGrantChanges(this.db,team) before updating spaces.
// Postgres: ...recoveryTables. No seed rows here (fresh restore targets must stay empty).
// After loading PostgreSQL rows and before knowledge.rebuild: assertRestoredCurrent(this.db).
// Registry.operator: after MIRA_OPERATORS, before the first-account fallback,
// const successor = recoveryOperator(this.db); if (successor) return successor === user
// HTTP: POST /api/recovery => await recoveryApi(store, user, input, login) from ./recovery.ts
// Worker: await recoveryTick(store) periodically, drain before closing the database.
// Profile: mount RecoveryHandover.vue so a non-operator can accept a pending transfer.
import type { DatabaseSync } from 'node:sqlite'
import type { Space } from '../shared/types.ts'
import { mkdirSync, readFileSync, renameSync, writeFileSync, rmSync } from 'node:fs'
import { resolve } from 'node:path'
import { AppError, check, fingerprint, uid } from './core.ts'

export const recoveryTables = [
  'recoverySettings',
  'recoveryEvents',
  'recoveryCopies',
  'recoveryErasures',
] as const
export function initRecovery(db: DatabaseSync) {
  // PostgreSQL opens an in-memory Store, then sets temp_store to MEMORY.
  // Changing this pragma destroys existing TEMP tables and triggers. Select
  // its final value before registering any projection change listeners.
  if (db.prepare("SELECT file FROM pragma_database_list WHERE name='main'").get()?.file === '')
    db.exec('PRAGMA temp_store=MEMORY')
  db.exec(`
    CREATE TABLE IF NOT EXISTS recoverySettings(id TEXT PRIMARY KEY,body TEXT NOT NULL);
    CREATE TABLE IF NOT EXISTS recoveryEvents(id TEXT PRIMARY KEY,at INTEGER NOT NULL,kind TEXT NOT NULL,body TEXT NOT NULL);
    CREATE INDEX IF NOT EXISTS recovery_history ON recoveryEvents(at);
    CREATE TABLE IF NOT EXISTS recoveryCopies(id TEXT PRIMARY KEY,at INTEGER NOT NULL,expires INTEGER NOT NULL,body TEXT NOT NULL);
    CREATE INDEX IF NOT EXISTS recovery_expiry ON recoveryCopies(expires);
    CREATE TABLE IF NOT EXISTS recoveryErasures(id TEXT PRIMARY KEY,at INTEGER NOT NULL,token TEXT NOT NULL);
  `)
  assertRestoredCurrent(db)
  // Some direct per-record deletions do not go through bulk retention.
  // The TEMP triggers only mark this Store transaction. They do not run
  // during file backup or mutate a restored projection while loading it.
  if (!watched.has(db)) {
    db.function('mira_recovery_changed', (kind, id) => {
      const batch = transactions.get(db)
      if (batch) batch.removals.add(fingerprint([kind, id]))
      return 0
    })
    for (const [table, action, condition] of [
      ['staffMemories', 'DELETE', '1'],
      ['connections', 'DELETE', '1'],
      [
        'connections',
        'UPDATE',
        "OLD.secret IS NOT NEW.secret OR (json_extract(OLD.body,'$.enabled') AND NOT json_extract(NEW.body,'$.enabled'))",
      ],
      ['accounts', 'UPDATE', 'OLD.secret IS NOT NULL AND OLD.secret IS NOT NEW.secret'],
    ]) {
      if (db.prepare("SELECT 1 FROM sqlite_schema WHERE type='table' AND name=?").get(table))
        db.exec(
          'CREATE TEMP TRIGGER recovery_' +
            table +
            '_' +
            action +
            ' AFTER ' +
            action +
            ' ON ' +
            table +
            " WHEN EXISTS (SELECT 1 FROM recoverySettings WHERE id='guard') AND (" +
            condition +
            ") BEGIN SELECT mira_recovery_changed('" +
            table +
            "',OLD.id); END",
        )
    }
    watched.add(db)
  }
}

export function setting<T>(db: DatabaseSync, id: string): T | undefined {
  const row = db.prepare('SELECT body FROM recoverySettings WHERE id=?').get(id)
  return row && JSON.parse(String(row.body))
}
export function saveSetting(db: DatabaseSync, id: string, value: unknown) {
  db.prepare('INSERT INTO recoverySettings VALUES(?,?) ON CONFLICT(id) DO UPDATE SET body=excluded.body').run(
    id,
    JSON.stringify(value),
  )
}
export function recoveryOperator(db: DatabaseSync) {
  return setting<string>(db, 'operator')
}

type Guard = { id: string; directory: string }
const blocked = '删除或撤权记录晚于快照，或无法核实最新记录。禁止上线，请按恢复演练文档隔离核对。'
export function latestErasure(db: DatabaseSync) {
  return String(db.prepare('SELECT id FROM recoveryErasures ORDER BY rowid DESC LIMIT 1').get()?.id || '')
}
function head(g: Guard) {
  check(/^[\w-]{16}$/.test(g.id), blocked, 409)
  return resolve(g.directory, '.mira-erasure-' + g.id + '.head')
}
function validate(g: Guard, nonce: string) {
  try {
    check(readFileSync(head(g), 'utf8') === fingerprint([g.id, nonce]), blocked, 409)
  } catch {
    throw new AppError(blocked, 409)
  }
}

// Keep a separately protected high-water mark outside every restorable image.
// A lost/older ledger or a rolled-back database must never authorize an old image.
// Only the server's configured directory is trusted when opening restored data.
export function registerGuard(db: DatabaseSync, root: string, authenticated = false) {
  const directory = resolve(process.env.MIRA_RECOVERY_LEDGER_DIR || root)
  db.exec('BEGIN IMMEDIATE')
  try {
    const existing = setting<Guard>(db, 'guard')
    if (existing) {
      check(
        existing.directory === directory || (authenticated && !process.env.MIRA_RECOVERY_LEDGER_DIR),
        '删除记录目录已变更，请用 MIRA_RECOVERY_LEDGER_DIR 指定原目录',
        409,
      )
      validate(existing, latestErasure(db))
    } else {
      mkdirSync(directory, { recursive: true, mode: 0o700 })
      const g = { id: uid(), directory }
      writeFileSync(head(g), fingerprint([g.id, latestErasure(db)]), { flag: 'wx', mode: 0o600, flush: true })
      saveSetting(db, 'guard', g)
    }
    db.exec('COMMIT')
  } catch (e) {
    db.exec('ROLLBACK')
    throw e
  }
}
export function checkRecoveryGuard(
  db: DatabaseSync,
  root: string,
  live?: DatabaseSync,
  authenticated = false,
) {
  const g = setting<Guard>(db, 'guard')
  check(g, blocked, 409)
  const nonce = latestErasure(db)
  if (live) check(setting<Guard>(live, 'guard')?.id === g.id && nonce === latestErasure(live), blocked, 409)
  const trusted = {
    id: g.id,
    directory: resolve(process.env.MIRA_RECOVERY_LEDGER_DIR || (authenticated ? g.directory : root)),
  }
  check(trusted.directory === g.directory || !!process.env.MIRA_RECOVERY_LEDGER_DIR, blocked, 409)
  validate(trusted, nonce)
  // Plain SQLite images cannot select an arbitrary filesystem destination.
  if (g.directory !== trusted.directory) saveSetting(db, 'guard', trusted)
}

export function assertRestoredCurrent(db: DatabaseSync) {
  check(!setting(db, 'snapshot'), '不能直接启动备份文件，请先恢复到隔离位置', 409)
  if (!setting(db, 'restored')) return
  const g = setting<Guard>(db, 'guard')
  check(g, blocked, 409)
  validate(g, latestErasure(db))
}

const watched = new WeakSet<DatabaseSync>()
type Transaction = { removals: Set<string>; change?: { g: Guard; id: string; before: string } }
const transactions = new WeakMap<DatabaseSync, Transaction>()

function advance(g: Guard, id: string, before: string) {
  validate(g, before)
  const path = head(g),
    temp = path + '.' + id
  writeFileSync(temp, fingerprint([g.id, id]), { flag: 'wx', mode: 0o600, flush: true })
  try {
    renameSync(temp, path)
  } finally {
    rmSync(temp, { force: true })
  }
}

// Store.atomic can roll back after an impact preview. Do not advance the
// independent guard on a preview, refused action or other application error.
export function withRecoveryLedger<T>(db: DatabaseSync, fn: () => T): T {
  if (transactions.has(db)) return fn()
  const tx: Transaction = { removals: new Set() }
  transactions.set(db, tx)
  try {
    const value = fn()
    if (tx.removals.size) appendErasure(db, '', 'records', [...tx.removals])
    if (tx.change) advance(tx.change.g, tx.change.id, tx.change.before)
    return value
  } finally {
    transactions.delete(db)
  }
}

function accessChanged(a: Space, b: Space) {
  const lost = (prior: string[] = [], next: string[] = []) => prior.some((id) => !next.includes(id))
  const differs = (x: unknown, y: unknown) => fingerprint([x]) !== fingerprint([y])
  if (
    lost(a.models, b.models) ||
    a.members.some((m) => {
      const n = b.members.find((v) => v.id === m.id)
      return !n || m.role !== n.role || m.access !== n.access
    })
  )
    return true
  if (
    a.services.some((s) => {
      const n = b.services.find((v) => v.id === s.id)
      return (
        !n ||
        (s.enabled && !n.enabled) ||
        lost(s.allowed, n.allowed) ||
        (s.allowSkills && !n.allowSkills) ||
        differs(
          [s.policy?.scope, s.policy?.grants, s.policy?.link],
          [n.policy?.scope, n.policy?.grants, n.policy?.link],
        )
      )
    })
  )
    return true
  if (
    a.agents.some((item) => {
      const n = b.agents.find((v) => v.id === item.id)
      const prior = item.releases.find((r) => r.v === item.live)
      const current = n?.releases.find((r) => r.v === n.live)
      return (
        !n ||
        lost(n.revoked, item.revoked) ||
        lost(item.pilot?.members, n.pilot?.members) ||
        (!!prior && (!current || prior.audience !== current.audience || lost(prior.members, current.members)))
      )
    })
  )
    return true
  if (
    a.skills.some((s) => {
      const n = b.skills.find((v) => v.id === s.id)
      return (
        !n ||
        (s.enabled && !n.enabled) ||
        s.scope !== n.scope ||
        s.owner !== n.owner ||
        lost(s.agentIds, n.agentIds) ||
        lost(s.employeeIds, n.employeeIds) ||
        differs(s.grants, n.grants)
      )
    })
  )
    return true
  if (
    a.employees?.some((e) => {
      const n = b.employees?.find((v) => v.id === e.id)
      return (
        !n ||
        (e.status === 'active' && n.status !== 'active') ||
        e.manager !== n.manager ||
        lost(e.dispatchers, n.dispatchers) ||
        differs([e.agents, e.tools, e.until], [n.agents, n.tools, n.until])
      )
    })
  )
    return true
  return !!(
    a.business?.rules.some(
      (r) =>
        r.enabled &&
        differs(
          r,
          b.business?.rules.find((n) => r.service === n.service && r.tool === n.tool),
        ),
    ) ||
    b.business?.stops.some(
      (stop) => !a.business?.stops.some((s) => s.kind === stop.kind && s.key === stop.key),
    ) ||
    a.egress?.rules.some(
      (r) =>
        r.enabled &&
        differs(
          r,
          b.egress?.rules.find((n) => n.target === r.target && n.kind === r.kind),
        ),
    )
  )
}

export function trackGrantChanges(db: DatabaseSync, team: Space) {
  if (!setting(db, 'guard')) return
  const row = db.prepare('SELECT body FROM spaces WHERE id=?').get(team.id)
  if (row && accessChanged(JSON.parse(String(row.body)), team))
    appendErasure(db, team.id, 'access', [team.id])
}

// Call in the same transaction as the deletion/revocation. One salted digest per
// batch, no plaintext subject, team, record IDs or content. Row order, not clock
// resolution, distinguishes a deletion immediately following a backup.
export function appendErasure(db: DatabaseSync, team: string, kind: string, ids: string[]) {
  if (!ids.length) return
  const own = !db.isTransaction
  if (own) db.exec('BEGIN IMMEDIATE')
  try {
    const g = setting<Guard>(db, 'guard')
    const id = uid()
    const tx = transactions.get(db)
    const before = tx?.change?.before ?? (g ? latestErasure(db) : '')
    db.prepare('INSERT INTO recoveryErasures VALUES(?,?,?)').run(
      id,
      Date.now(),
      fingerprint([id, team, kind, ids]),
    )
    if (g) {
      // Advance before COMMIT. Failure rolls back the deletion. A crash between
      // the two durability boundaries fails closed and requires reconciliation.
      if (tx) tx.change = { g, id, before }
      else advance(g, id, before)
    }
    if (own) db.exec('COMMIT')
  } catch (e) {
    if (own) db.exec('ROLLBACK')
    throw e
  }
}
