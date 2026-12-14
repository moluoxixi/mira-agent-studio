import type { DatabaseSync } from 'node:sqlite'
import type { Store } from './store.ts'
import type { Space } from '../shared/types.ts'
import type { LogEvent, LogInput } from '../shared/logs.ts'
import { digest, uid } from './core.ts'
import { gatewayTableKey } from './gateway.ts'
import { logSources, projectSource, type LogSource } from './logs-source.ts'
import { eventKey, protectedLog, ranks, safeEvent, safeAuditView } from './logs-safe.ts'

export const logTables = ['logEvents', 'logArchive', 'logBatches', 'logPolicies', 'logGaps'] as const
const installed = new WeakMap<DatabaseSync, Set<LogSource>>()
type Writer = Pick<Store, 'db'>
const schema = `
  CREATE TABLE IF NOT EXISTS logEvents(
    team TEXT NOT NULL,id TEXT NOT NULL,kind TEXT NOT NULL,at INTEGER NOT NULL,
    body TEXT,hash TEXT,batch TEXT,PRIMARY KEY(team,id));
  CREATE INDEX IF NOT EXISTS log_time ON logEvents(team,at);
  CREATE INDEX IF NOT EXISTS log_kind ON logEvents(team,kind,at);
  CREATE TABLE IF NOT EXISTS logArchive(
    team TEXT NOT NULL,batch TEXT NOT NULL,id TEXT NOT NULL,body TEXT NOT NULL,PRIMARY KEY(team,batch,id));
  CREATE TABLE IF NOT EXISTS logBatches(
    team TEXT NOT NULL,id TEXT NOT NULL,at INTEGER NOT NULL,body TEXT NOT NULL,PRIMARY KEY(team,id));
  CREATE TABLE IF NOT EXISTS logPolicies(
    team TEXT NOT NULL,kind TEXT NOT NULL,level INTEGER NOT NULL,body TEXT NOT NULL,PRIMARY KEY(team,kind));
  CREATE TABLE IF NOT EXISTS logGaps(
    team TEXT NOT NULL,id TEXT NOT NULL,source TEXT NOT NULL,since INTEGER NOT NULL,
    updated INTEGER NOT NULL,dropped INTEGER NOT NULL,recovered INTEGER,PRIMARY KEY(team,id));
  CREATE UNIQUE INDEX IF NOT EXISTS log_gap_open ON logGaps(team,source) WHERE recovered IS NULL;
  CREATE TEMP TABLE IF NOT EXISTS logDirty(team TEXT,source TEXT,ordinal INTEGER,PRIMARY KEY(team,source,ordinal));
`
// Keep just the id when a policy drops or expires an ordinary event. Re-importing
// an old run or receiving the same delivery again must not resurrect it.
const insert = `INSERT INTO logEvents(team,id,kind,at,body,hash)
  SELECT ?,?,?,?,CASE WHEN keep THEN ? END,CASE WHEN keep THEN ? END FROM
    (SELECT ? >= coalesce((SELECT level FROM logPolicies WHERE team=? AND kind=?),0) AS keep)
  WHERE true ON CONFLICT(team,id) DO NOTHING`
function persist(db: DatabaseSync, e: LogEvent) {
  const body = JSON.stringify(e)
  db.prepare(insert).run(
    e.team,
    e.id,
    e.kind,
    e.at,
    body,
    digest(body),
    protectedLog(e) ? 2 : ranks[e.level],
    e.team,
    e.kind,
  )
  return e.id
}

export function initLogs(db: DatabaseSync, telemetry?: Store['telemetry']) {
  if (!installed.has(db)) {
    db.exec(schema)
    installed.set(db, new Set())
    db.function('mira_audit_view', (body, operator) => safeAuditView(String(body), !!operator))
    // Only identifiers are queued. Capture the *previous* immutable facts in
    // the updating/deleting transaction. Current records remain in the source
    // tables and are projected once at read time. Loading explicit Postgres
    // rowids on restart therefore never competes with restored log rows.
    db.function('mira_log_previous', (table, team, ordinal, body, space) => {
      const pack = (v: LogInput) => {
        const e = safeEvent(String(team), v)
        const data = JSON.stringify(e)
        return {
          id: e.id,
          kind: e.kind,
          at: e.at,
          body: data,
          hash: digest(data),
          level: protectedLog(e) ? 2 : ranks[e.level],
        }
      }
      try {
        const events = projectSource(
          table as LogSource,
          String(body),
          JSON.parse(String(space || '{}')),
          Number(ordinal),
        )
        return JSON.stringify(events.map(pack))
      } catch {
        // Never block correction or deletion of an invalid legacy row.
        return JSON.stringify([
          pack({
            id: eventKey('invalid', table, ordinal, digest(String(body))),
            kind: 'system',
            source: String(table),
            action: '采集失败',
            status: 'error',
            code: 'INVALID_SOURCE_RECORD',
            dropped: 1,
          }),
        ])
      }
    })
  }
  prepareSources(db)
  telemetry?.onDelivery((team, source, dropped) => {
    if (dropped) logGap({ db }, team, source, dropped)
    else logRecovered({ db }, team, source)
  })
}
function prepareSources(db: DatabaseSync) {
  const ready = installed.get(db)!
  const tables = new Set(
    db
      .prepare("SELECT name FROM sqlite_master WHERE type='table'")
      .all()
      .map((r) => r.name),
  )
  for (const table of logSources) {
    if (ready.has(table) || !tables.has(table)) continue
    const condition = table === 'billingEntries' ? " WHERE kind='audit'" : ''
    const when = table === 'billingEntries' ? " WHEN NEW.kind='audit'" : ''
    db.exec(`INSERT OR IGNORE INTO logDirty SELECT team,'${table}',rowid FROM ${table}${condition}`)
    for (const op of ['INSERT', 'UPDATE'])
      db.exec(`CREATE TEMP TRIGGER dirty_${table}_${op} AFTER ${op} ON ${table}${when}
      BEGIN INSERT INTO logDirty VALUES(NEW.team,'${table}',NEW.rowid) ON CONFLICT DO NOTHING; END;`)
    if (table === 'jobs' || table === 'runs' || table === 'staffCases') {
      const space = table === 'staffCases' ? '(SELECT body FROM spaces WHERE id=OLD.team)' : 'NULL'
      for (const op of ['UPDATE', 'DELETE'])
        db.exec(`CREATE TEMP TRIGGER retain_${table}_${op} BEFORE ${op} ON ${table}
        BEGIN
          INSERT INTO logEvents(team,id,kind,at,body,hash)
          SELECT OLD.team,json_extract(value,'$.id'),json_extract(value,'$.kind'),json_extract(value,'$.at'),
            CASE WHEN json_extract(value,'$.level')>=coalesce(p.level,0) THEN json_extract(value,'$.body') END,
            CASE WHEN json_extract(value,'$.level')>=coalesce(p.level,0) THEN json_extract(value,'$.hash') END
          FROM json_each(mira_log_previous('${table}',OLD.team,OLD.rowid,OLD.body,${space}))
          LEFT JOIN logPolicies p ON p.team=OLD.team AND p.kind=json_extract(value,'$.kind')
          WHERE true ON CONFLICT(team,id) DO NOTHING;
        END;`)
    }
    ready.add(table)
  }
}

export function syncLogs(store: Writer, team: Space) {
  const { db } = store
  if (!installed.has(db)) initLogs(db)
  else prepareSources(db)
  for (const table of logSources) {
    if (!installed.get(db)?.has(table)) continue
    const sourceTeam = table === 'gatewayEvents' ? gatewayTableKey(team.id) : team.id
    const query = db.prepare(`SELECT s.rowid AS ordinal,s.body FROM logDirty d JOIN ${table} s
      ON s.rowid=d.ordinal AND s.team=d.team WHERE d.team=? AND d.source=? AND d.ordinal>?
      ${table === 'billingEntries' ? " AND s.kind='audit'" : ''} ORDER BY d.ordinal LIMIT 64`)
    let after = 0,
      failed = 0
    for (;;) {
      const batch = query.all(sourceTeam, table, after)
      for (const r of batch) {
        after = Number(r.ordinal)
        try {
          for (const e of projectSource(table, String(r.body), team, after)) {
            if (table === 'billingCalls' && e.run) {
              const run = db
                .prepare(
                  `SELECT json_extract(body,'$.v') AS v,json_extract(body,'$.job') AS job
              FROM runs WHERE team=? AND id=?`,
                )
                .get(team.id, e.run)
              if (run?.v) e.version = Number(run.v)
              if (run?.job) e.job = String(run.job)
              if (e.kind === 'model' && e.root) {
                const prior = db
                  .prepare(
                    `SELECT count(DISTINCT run) AS n FROM billingCalls WHERE team=? AND root=? AND run!=?
                AND at<=? AND json_extract(body,'$.kind')='model' AND json_extract(body,'$.agent')=?
                AND json_extract(body,'$.status')='error'`,
                  )
                  .get(team.id, e.root, e.run, e.at!, e.agent!)
                e.attempt = 1 + Number(prior?.n || 0)
              }
            }
            persist(db, safeEvent(team.id, e))
          }
        } catch {
          failed++
        }
      }
      if (batch.length < 64) break
    }
    if (after) {
      if (failed) logGap(store, team.id, 'collector.' + table, failed)
      else logRecovered(store, team.id, 'collector.' + table)
    }
    db.prepare('DELETE FROM logDirty WHERE team=? AND source=?').run(sourceTeam, table)
  }
}

export function emitEvent(store: Writer, teamId: string, event: LogInput) {
  if (!installed.has(store.db)) initLogs(store.db)
  try {
    const e = safeEvent(teamId, event)
    const id = persist(store.db, e)
    if (e.source !== 'collector') logRecovered(store, teamId, 'collector')
    return id
  } catch {
    // Failure to collect a log must not cause a business operation to be retried.
    // Track the gap independently from the affected log table.
    logGap(store, teamId, 'collector', 1)
    return undefined
  }
}
const safeSource = (s: string) =>
  safeEvent('team', { kind: 'system', source: s, status: 'gap', id: 'source' }).source
export function logGap(store: Writer, team: string, component: string, dropped = 1, at = Date.now()) {
  const db = store.db,
    source = safeSource(component)
  if (!installed.has(db)) initLogs(db)
  db.prepare(
    `INSERT INTO logGaps(team,id,source,since,updated,dropped) VALUES(?,?,?,?,?,?)
    ON CONFLICT(team,source) WHERE recovered IS NULL DO UPDATE SET
    updated=max(logGaps.updated,excluded.updated),dropped=logGaps.dropped+excluded.dropped`,
  ).run(team, uid(), source, at, at, Number.isSafeInteger(dropped) && dropped > 0 ? dropped : 1)
}
export function logRecovered(store: Writer, team: string, component: string, at = Date.now()) {
  const db = store.db,
    source = safeSource(component)
  if (!installed.has(db)) initLogs(db)
  const gap = db
    .prepare('SELECT id,since,updated,dropped FROM logGaps WHERE team=? AND source=? AND recovered IS NULL')
    .get(team, source)
  if (!gap) return
  const recovered = Math.max(Number(gap.updated), at)
  const base = {
    source,
    since: Number(gap.since),
    dropped: Number(gap.dropped),
    recoveredAt: recovered,
    ms: recovered - Number(gap.since),
  }
  persist(
    db,
    safeEvent(team, {
      ...base,
      id: String(gap.id),
      kind: 'system',
      action: '采集失败',
      code: 'COLLECTION_GAP',
      status: 'gap',
      at: base.since,
    }),
  )
  persist(
    db,
    safeEvent(team, {
      ...base,
      id: eventKey(gap.id, 'recovered'),
      kind: 'system',
      action: '恢复采集',
      status: 'recovered',
      at: recovered,
      corrects: String(gap.id),
    }),
  )
  db.prepare('UPDATE logGaps SET recovered=? WHERE team=? AND id=?').run(recovered, team, gap.id)
}
export function currentGaps(store: Writer, team: string) {
  return store.db
    .prepare('SELECT * FROM logGaps WHERE team=? AND recovered IS NULL')
    .all(team)
    .map((g) =>
      safeEvent(team, {
        kind: 'system',
        id: String(g.id),
        source: String(g.source),
        action: '采集失败',
        code: 'COLLECTION_GAP',
        status: 'gap',
        dropped: Number(g.dropped),
        at: Number(g.since),
        since: Number(g.since),
        ms: Date.now() - Number(g.since),
      }),
    )
}

/** Mandatory audit writes fail closed with the transaction, including on exports. */
export function auditLog(
  store: Store,
  team: string,
  user: string,
  entry: Omit<LogInput, 'kind' | 'source' | 'actor'>,
) {
  const event = safeEvent(team, { ...entry, actor: user, kind: 'audit', source: 'logs' })
  persist(store.db, event)
  const mirror = {
    id: event.id,
    actor: user,
    at: event.at,
    by: user,
    action: event.action,
    target: event.target || event.id,
    detail: event.id,
  }
  store.audit(team, mirror)
  return event.id
}
