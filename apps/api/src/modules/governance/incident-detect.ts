import { governanceQueries } from './repository.generated.ts'
import type { LogEvent } from '@mira/domain/logs'
import type { Space } from '@mira/domain/types'
import type { IncidentRoute, IncidentRule, IncidentSettings } from '@mira/domain/incident'
import type { Workspace } from '../../infrastructure/storage/workspace.ts'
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

function verified(team: string, row?: Record<string, unknown>) {
  if (!row || typeof row.body !== 'string' || digest(row.body) !== row.hash) return
  try {
    const event: LogEvent = JSON.parse(row.body)
    if (event.team !== team || event.id !== row.id || !activeGateway(team, event)) return
    return safeEvent(team, event)
  } catch {
    // Never display an unchecked source, including a damaged archive.
    return
  }
}
export function originalEvent(store: Workspace, team: string, id: string) {
  return verified(team, governanceQueries(store.db).getLogEventsByTeamId({ team, id }))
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

export function recount(store: Workspace, team: string, c: Incident) {
  const counts = governanceQueries(store.db).getIncidentFactsByTeamIncident({ team, incident: c.id })!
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
function batch(store: Workspace, t: Space, now: number, policy: IncidentSettings) {
  const { db } = store
  const team = t.id
  const touched = new Map<string, Incident>()
  const byId = governanceQueries(db).getIncidentFactsIncidentBodyByTeamId
  const corrected = governanceQueries(db).getIncidentFactsIncidentBodyByTeamEventLatest
  // A permission error can be projected again as a run and job failure. Only
  // suppress those summaries when the same run has its own verified denial.
  const blocked = governanceQueries(db).getLogEventsByTeamKind
  const unclaimed = governanceQueries(db).listIncidentFactsBodyByTeamScopeIncident
  const recent = governanceQueries(db).getIncidentCasesBodyByTeamScope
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
      const raw = verified(team, blocked({ team, fromAt: e.at - 120000, toAt: e.at + 120000, run: e.run }))
      if (raw?.source === 'egress' && raw.delivery === 'blocked' && raw.owner === e.owner) return
    }
    const existing = byId({ team, id: f.id }) || (e.corrects && corrected({ team, event: e.corrects }))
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
        governanceQueries(db).removeIncidentFactsByTeamScopeIncident({ team, scope: fact.scope, at: fact.at })
      return
    }
    saveFact(store, team, fact)
    const row = recent({ team, scope: fact.scope, from, untilAt: fact.at + span })
    let c = row ? decodeIncident(row) : undefined
    const window = unclaimed({ team, scope: fact.scope, from, at: fact.at }).map(decodeFact)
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

export function scanTeam(store: Workspace, t: Space, now: number) {
  if (!currentOwner(t)) return false
  const changed = reconcileAssignments(store, t, now)
  syncLogs(store, t)
  const state = scanState(store, t.id)
  const query = governanceQueries(store.db).listLogEventsByTeam
  const work = batch(store, t, now, state.settings)
  let dirty = false
  for (;;) {
    const entries = query({ team: t.id, rowid: state.position })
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
  const purge = governanceQueries(store.db).removeIncidentFactsByTeamIncident({
    team: t.id,
    at: now - 3600000,
  })
  return dirty || changed || !!purge.changes
}
export function tickIncident(store: Workspace, now = Date.now()) {
  let dirty = false
  for (const row of governanceQueries(store.db).listSpacesId({})) {
    const run = () => {
      const current = governanceQueries(store.db).getSpacesBodyById({ id: row.id })
      return current && scanTeam(store, JSON.parse(String(current.body)), now)
    }
    if (store.db.isTransaction ? run() : store.atomic(run)) dirty = true
  }
  return dirty
}

export function exercise(store: Workspace, t: Space, nonce: string, now: number) {
  const id = fingerprint([t.id, 'incident-drill', nonce])
  const existing = governanceQueries(store.db).getIncidentCasesBodyByTeamScopeForExercise({
    team: t.id,
    scope: id,
  })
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
