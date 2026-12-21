import type { LogEvent } from '@mira/domain/logs'
import type { Space } from '@mira/domain/types'
import type { IncidentRoute, IncidentRule, IncidentSettings } from '@mira/domain/incident'
import type { Store } from '../../infrastructure/storage/store.ts'
import { digest, fingerprint, required, uid } from '@mira/runner/guards'
import { activeGateway, safeEvent, logGap, syncLogs } from '../logs/public.ts'
import {
  currentOwner,
  decodeFact,
  decodeIncident,
  handling,
  incidentById,
  reconcileAssignments,
  record,
  saveFact,
  saveIncident,
  saveScan,
  scanState,
  scopeOf,
  type Fact,
  type Incident,
} from './incident-data.ts'

const eventSql = `SELECT l.rowid AS seq,l.id,l.hash,coalesce(l.body,a.body) AS body
  FROM logEvents l LEFT JOIN logArchive a ON l.team=a.team AND l.batch=a.batch AND l.id=a.id
  WHERE l.team=? `
function verified(team: string, row?: Record<string, unknown>) {
  if (!row || typeof row.body !== 'string' || digest(row.body) !== row.hash) return
  try {
    const event: LogEvent = JSON.parse(row.body)
    if (event.team === team && event.id === row.id && activeGateway(team, event))
      return safeEvent(team, event)
  } catch {
    // Never display an unchecked source, including a damaged archive.
  }
}
export function originalEvent(store: Store, team: string, id: string) {
  return verified(team, store.db.prepare(eventSql + ' AND l.id=?').get(team, id))
}
const isDenial = (e: LogEvent) => e.status === 'denied' || e.status === 'rejected' || e.status === 'limited'
function direction(e: LogEvent, download: boolean): IncidentRoute {
  if (e.delivery === 'confirmed') return 'delivered'
  if (e.delivery === 'blocked' || e.delivery === 'unsent') return 'blocked'
  if (e.delivery === 'sent' || e.delivery === 'unknown') return 'unknown'
  if (isDenial(e) || e.status === 'invalid') return 'blocked'
  return e.status === 'done' && (download || e.action === '对外发送') ? 'delivered' : 'unknown'
}

function observe(e: LogEvent, demo?: number): Fact | undefined {
  // A run failure may also have a system projection. It is not a second
  // access attempt. Likewise, writing an incident audit must never alert itself.
  if (e.kind === 'system' || e.code?.startsWith('INCIDENT') || e.action === '审批决定') return
  const download =
    e.action.startsWith('导出') || e.source === 'export' || /^(EXPORT|DOWNLOAD)(_|$)/.test(e.code || '')
  const external =
    e.source === 'egress' ||
    e.action === '对外发送' ||
    e.code?.startsWith('OUTBOUND') ||
    !!(e.delivery && (e.service || e.target || e.receiver || e.application || e.operation))
  const outbound = !!e.staff && external && !download
  const denial = isDenial(e)
  const reset =
    (e.status === 'allowed' || e.status === 'done') &&
    (download ||
      external ||
      e.source === 'gateway' ||
      e.kind === 'mcp' ||
      e.action === '访问资料' ||
      e.action === '策略决定')
  if (!denial && !download && !external && !reset && !e.corrects) return
  const who = e.staff || e.actor || e.owner
  if (!who && !e.application && !e.corrects && !e.operation && !e.call) return
  const scope =
    demo != null
      ? e.actor!
      : fingerprint([
          e.team,
          e.gatewayMode,
          e.application,
          e.staff ? 'staff' : 'actor',
          who,
          e.lane === 'personal' ? 'private' : undefined,
        ])
  const group = e.operation
    ? ['operation', e.application, e.operation]
    : e.call
      ? ['call', e.application, e.call]
      : ['event', e.id]
  // An explicit non-delivery permits a new run with the original operation
  // number. Only projections of the same attempt share the delivery fact.
  if (e.operation && e.run && ['operations', 'operation', 'egress'].includes(e.source)) group.push(e.run)
  const id = fingerprint([e.team, e.gatewayMode, ...group])
  const route = direction(e, download)
  return {
    id,
    scope,
    event: e.id,
    latest: e.id,
    at: e.at,
    updated: e.at,
    route,
    type: download ? 'download' : external ? 'external' : 'access',
    rows: download ? (e.count ?? 1) : 0,
    denial,
    outbound,
    reset,
    demo,
  }
}

export function recount(store: Store, team: string, c: Incident) {
  const counts = store.db
    .prepare(
      `SELECT min(at) AS first,max(at) AS last,
    sum(json_extract(body,'$.route')='delivered') AS delivered,
    sum(json_extract(body,'$.route')='blocked') AS blocked,
    sum(json_extract(body,'$.route')='unknown') AS unknown,
    sum(json_extract(body,'$.copy') IN ('pending','contacted')) AS pending
    FROM incidentFacts WHERE team=? AND incident=?`,
    )
    .get(team, c.id)!
  c.from = Number(counts.first)
  c.to = Number(counts.last)
  c.totals = {
    delivered: Number(counts.delivered),
    blocked: Number(counts.blocked),
    unknown: Number(counts.unknown),
  }
  c.pending = Number(counts.pending)
}

function openCase(
  team: Space,
  scope: string,
  policy: IncidentSettings,
  now: number,
  drill: boolean,
): Incident {
  const owner = required(currentOwner(team))
  return {
    id: uid(),
    scope,
    owner: owner.id,
    ownerAccess: scopeOf(owner),
    stage: 'new',
    rev: 0,
    drill,
    rules: [],
    history: [],
    controls: [],
    at: now,
    updated: now,
    from: now,
    to: now,
    policy,
    notified: false,
    totals: { delivered: 0, blocked: 0, unknown: 0 },
    pending: 0,
    paused: 0,
  }
}
function updateCopy(f: Fact) {
  if (f.route === 'delivered' && f.type !== 'access') f.copy ??= 'pending'
  else delete f.copy
}

// Event-time windows, not the worker's polling interval. Never let projections
// of the same call create separate claims or increment a threshold twice.
function batch(store: Store, t: Space, now: number, policy: IncidentSettings) {
  const { db } = store
  const team = t.id
  const touched = new Map<string, Incident>()
  const byId = db.prepare('SELECT incident,body FROM incidentFacts WHERE team=? AND id=?')
  const corrected = db.prepare(
    'SELECT incident,body FROM incidentFacts WHERE team=? AND (event=? OR latest=?)',
  )
  // A permission error can be projected again as a run and job failure. Only
  // suppress those summaries when the same run has its own verified denial.
  const blocked = db.prepare(
    eventSql +
      ` AND l.kind='audit' AND l.at BETWEEN ? AND ?
    AND json_valid(coalesce(l.body,a.body))
    AND json_extract(coalesce(l.body,a.body),'$.run')=?
    AND json_extract(coalesce(l.body,a.body),'$.code')='OUTBOUND_BLOCKED'`,
  )
  const unclaimed = db.prepare(`SELECT body FROM incidentFacts WHERE team=? AND scope=? AND incident IS NULL
    AND at BETWEEN ? AND ? ORDER BY at DESC,rowid DESC`)
  const recent = db.prepare(`SELECT body FROM incidentCases WHERE team=? AND scope=? AND stage!='closed'
    AND json_extract(body,'$.to')>=? AND json_extract(body,'$.from')<=? ORDER BY updated DESC,rowid DESC LIMIT 1`)
  const span = policy.minutes * 60000
  function remember(c: Incident) {
    if (!touched.has(c.id) && c.rev) {
      if (c.stage !== 'new') handling(c)
      c.notified = false
    }
    touched.set(c.id, c)
    saveIncident(store, team, c)
  }
  function ingest(e: LogEvent, demo?: number) {
    const f = observe(e, demo)
    if (!f) return
    if (
      f.denial &&
      e.run &&
      ((e.source === 'runtime' && e.action === '结束运行') ||
        (e.source === 'jobs' && e.action === '任务状态'))
    ) {
      // Some persisted summaries use the start time of the run. A run is
      // bounded to two minutes, regardless of worker polling or archive lag.
      const raw = verified(team, blocked.get(team, e.at - 120000, e.at + 120000, e.run))
      if (raw?.source === 'egress' && raw.delivery === 'blocked' && raw.owner === e.owner) return
    }
    const existing = byId.get(team, f.id) || (e.corrects && corrected.get(team, e.corrects, e.corrects))
    let fact = f
    if (existing) {
      const old = decodeFact(existing)
      // A public MCP call also has a business ledger entry. Prefer its
      // matching egress receipt for recipient and field metadata, even if the
      // ledger was scanned first. Never override a manually verified route.
      const prior =
        e.source === 'egress' && e.operation && !old.manual
          ? originalEvent(store, team, old.latest)
          : undefined
      const receipt =
        prior &&
        (prior.source === 'operations' || prior.source === 'operation') &&
        prior.run === e.run &&
        (old.route === 'unknown' || old.route === f.route)
      // An explicit terminal receipt can settle a pending send. A replay of
      // the earlier send, including a job summary, cannot undo it.
      if (
        !receipt &&
        (old.latest === f.event ||
          old.updated > f.updated ||
          (old.route !== 'unknown' && (!e.corrects || f.route === 'unknown')) ||
          (old.route === f.route && old.denial === f.denial))
      )
        return
      const denial = f.denial || !!(receipt && old.denial)
      fact = {
        ...old,
        latest: e.id,
        updated: Math.max(e.at, old.updated),
        route: f.route,
        denial,
        reset: f.reset && !denial,
        manual: false,
      }
      if (old.manual && f.route === old.route) return
      if (existing.incident) {
        const c = incidentById(store, team, String(existing.incident))
        if (!c) return
        updateCopy(fact)
        saveFact(store, team, fact, c.id)
        remember(c)
        return
      }
    }
    // Unrelated successes only break a live denial streak. Do not keep a
    // second trail for every successful task in the team.
    const from = fact.at - span
    if (!existing && !fact.denial && !fact.outbound && !fact.rows) {
      if (fact.reset)
        db.prepare(
          `DELETE FROM incidentFacts WHERE team=? AND scope=? AND incident IS NULL
        AND at<=? AND json_extract(body,'$.denial') AND NOT json_extract(body,'$.outbound')
        AND NOT json_extract(body,'$.rows')`,
        ).run(team, fact.scope, fact.at)
      return
    }
    saveFact(store, team, fact)
    const row = recent.get(team, fact.scope, from, fact.at + span)
    let c = row ? decodeIncident(row) : undefined
    const window = unclaimed.all(team, fact.scope, from, fact.at).map(decodeFact)
    const rules: IncidentRule[] = []
    if (fact.rows && window.reduce((n, item) => n + item.rows, 0) >= policy.bulk) rules.push('bulk')
    if (fact.denial) {
      let consecutive = 0
      for (const item of window) {
        if (item.reset) break
        if (item.denial) consecutive++
      }
      if (consecutive >= policy.denials) rules.push('denials')
    }
    if (
      fact.outbound &&
      (fact.route === 'blocked' ||
        e.delivery === 'unknown' ||
        e.status === 'uncertain' ||
        window.filter((item) => item.outbound).length >= policy.outbound)
    )
      rules.push('outbound')
    if (!rules.length && !c) return
    c ??= openCase(t, fact.scope, policy, now, demo != null)
    for (const rule of rules) if (!c.rules.includes(rule)) c.rules.push(rule)
    for (const item of window) {
      updateCopy(item)
      saveFact(store, team, item, c.id)
      c.from = Math.min(c.from, item.at)
      c.to = Math.max(c.to, item.at)
    }
    remember(c)
  }
  function finish() {
    for (const c of touched.values()) {
      recount(store, team, c)
      record(store, team, c, { by: 'system', at: now, action: c.rev ? 'evidence' : 'opened' })
    }
    return [...touched.values()]
  }
  return { ingest, finish }
}

export function scanTeam(store: Store, t: Space, now: number) {
  if (!currentOwner(t)) return false
  const changed = reconcileAssignments(store, t, now)
  syncLogs(store, t)
  const state = scanState(store, t.id)
  const query = store.db.prepare(eventSql + ` AND l.rowid>? ORDER BY l.rowid LIMIT 256`)
  const work = batch(store, t, now, state.settings)
  let dirty = false
  for (;;) {
    const entries = query.all(t.id, state.position)
    for (const row of entries) {
      state.position = Number(row.seq)
      dirty = true
      if (!row.body && !row.hash) continue
      const e = verified(t.id, row)
      if (e) work.ingest(e)
      else if (!row.body || digest(String(row.body)) !== row.hash) logGap(store, t.id, 'incident', 1, now)
    }
    if (entries.length < 256) break
  }
  if (dirty) saveScan(store, t.id, state)
  work.finish()
  const purge = store.db
    .prepare(
      `DELETE FROM incidentFacts WHERE team=? AND incident IS NULL
    AND at<?`,
    )
    .run(t.id, now - 3600000)
  return dirty || changed || !!purge.changes
}
export function tickIncident(store: Store, now = Date.now()) {
  let dirty = false
  for (const row of store.db.prepare('SELECT id FROM spaces').all()) {
    const run = () => {
      const current = store.db.prepare('SELECT body FROM spaces WHERE id=?').get(row.id)
      return current && scanTeam(store, JSON.parse(String(current.body)), now)
    }
    if (store.db.isTransaction ? run() : store.atomic(run)) dirty = true
  }
  return dirty
}

export function exercise(store: Store, t: Space, nonce: string, now: number) {
  const id = fingerprint([t.id, 'incident-drill', nonce])
  const existing = store.db.prepare('SELECT body FROM incidentCases WHERE team=? AND scope=?').get(t.id, id)
  if (existing) return decodeIncident(existing)
  const policy = scanState(store, t.id).settings
  const work = batch(store, t, now, policy)
  for (let i = 0; i < 3; i++) {
    const e = safeEvent(t.id, {
      id: 'drill-' + id + '-' + i,
      kind: 'audit',
      source: 'export',
      action: '导出日志',
      code: 'EXPORT',
      status: i === 0 ? 'done' : i === 1 ? 'denied' : 'uncertain',
      count: i === 0 ? policy.bulk : 1,
      delivery: i === 0 ? 'confirmed' : i === 1 ? 'blocked' : 'unknown',
      actor: id,
      at: now - 2 + i,
    })
    work.ingest(e, i)
    if (!i) work.ingest(e, i)
  }
  return required(work.finish()[0])
}
