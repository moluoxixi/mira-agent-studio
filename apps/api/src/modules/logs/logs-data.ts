import { logsQueries } from './repository.generated.ts'
import { installLogs, installedTables } from '../../infrastructure/storage/schema.ts'
import { watchLogs } from '../../infrastructure/storage/schema.ts'
import type { Connection } from '../../infrastructure/storage/repository.ts'
import type { telemetry as createTelemetry } from '../../infrastructure/telemetry/telemetry.ts'
import type { Workspace } from '../../infrastructure/storage/workspace.ts'
import type { Space } from '@mira/domain/types'
import type { LogEvent, LogInput } from '@mira/domain/logs'
import { digest, uid } from '@mira/runner/guards'
import { gatewayTableKey } from '../gateway/public.ts'
import { logSources, projectSource, type LogSource } from './logs-source.ts'
import { eventKey, protectedLog, ranks, safeEvent, safeAuditView } from './logs-safe.ts'

const installed = new WeakMap<Connection, Set<LogSource>>()
type Writer = Pick<Workspace, 'db'>

// Keep just the id when a policy drops or expires an ordinary event. Re-importing
// an old run or receiving the same delivery again must not resurrect it.

function persist(db: Connection, e: LogEvent) {
  const body = JSON.stringify(e)
  logsQueries(db).saveLogEvents({
    team: e.team,
    id: e.id,
    kind: e.kind,
    at: e.at,
    body,
    hash: digest(body),
    level: protectedLog(e) ? 2 : ranks[e.level],
  })
  return e.id
}

export function initLogs(db: Connection, telemetry?: ReturnType<typeof createTelemetry>) {
  if (!installed.has(db)) {
    installLogs(db)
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
function prepareSources(db: Connection) {
  const ready = installed.get(db)!
  const tables = new Set(installedTables(db).map((r) => r.name))
  for (const table of logSources) {
    if (ready.has(table) || !tables.has(table)) continue
    watchLogs(db, table)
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
    let after = 0,
      failed = 0
    for (;;) {
      const batch = {
        billingEntries: () =>
          logsQueries(db).listLogDirtyOrdinalBodyByTeamSourceKind({
            team: sourceTeam,
            source: table,
            ordinal: after,
          }),
        gatewayEvents: () =>
          logsQueries(db).listLogDirtyOrdinalBodyByTeamSource({
            team: sourceTeam,
            source: table,
            ordinal: after,
          }),
        billingCalls: () =>
          logsQueries(db).listLogDirtyOrdinalBodyByTeamSourceForBillingCalls({
            team: sourceTeam,
            source: table,
            ordinal: after,
          }),
        audit: () =>
          logsQueries(db).listLogDirtyOrdinalBodyByTeamSourceForAudit({
            team: sourceTeam,
            source: table,
            ordinal: after,
          }),
        runs: () =>
          logsQueries(db).listLogDirtyOrdinalBodyByTeamSourceForRuns({
            team: sourceTeam,
            source: table,
            ordinal: after,
          }),
        jobs: () =>
          logsQueries(db).listLogDirtyOrdinalBodyByTeamSourceForJobs({
            team: sourceTeam,
            source: table,
            ordinal: after,
          }),
        staffCases: () =>
          logsQueries(db).listLogDirtyOrdinalBodyByTeamSourceForStaffCases({
            team: sourceTeam,
            source: table,
            ordinal: after,
          }),
      }[table]()
      for (const r of batch) {
        after = Number(r.ordinal)
        try {
          for (const e of projectSource(table, String(r.body), team, after)) {
            if (table === 'billingCalls' && e.run) {
              const run = logsQueries(db).getRunsVJobByTeamId({ team: team.id, id: e.run })
              if (run?.v) e.version = Number(run.v)
              if (run?.job) e.job = String(run.job)
              if (e.kind === 'model' && e.root) {
                const prior = logsQueries(db).getBillingCallsNByTeamRoot({
                  team: team.id,
                  root: e.root,
                  run: e.run,
                  at: e.at!,
                  agent: e.agent!,
                })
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
    logsQueries(db).removeLogDirtyByTeamSource({ team: sourceTeam, source: table })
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
  logsQueries(db).saveLogGaps({
    team,
    id: uid(),
    source,
    since: at,
    dropped: Number.isSafeInteger(dropped) && dropped > 0 ? dropped : 1,
  })
}
export function logRecovered(store: Writer, team: string, component: string, at = Date.now()) {
  const db = store.db,
    source = safeSource(component)
  if (!installed.has(db)) initLogs(db)
  const gap = logsQueries(db).getLogGapsByTeamSourceRecovered({ team, source })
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
  logsQueries(db).updateLogGapsRecoveredByTeamId({ recovered, team, id: gap.id })
}
export function currentGaps(store: Writer, team: string) {
  return logsQueries(store.db)
    .listLogGapsByTeamRecovered({ team })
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
  store: Workspace,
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
