import { installIncident, watchIncidents } from '../../infrastructure/storage/schema.ts'
import { governanceQueries } from './repository.generated.ts'
import type { Connection } from '../../infrastructure/storage/repository.ts'
import type { Workspace } from '../../infrastructure/storage/workspace.ts'
import type { Member } from '@mira/contracts/identity'
import type { Space } from '@mira/domain/types'
import type {
  CopyState,
  IncidentDestination,
  IncidentEntry,
  IncidentRoute,
  IncidentSettings,
  IncidentScope,
  IncidentSummary,
  incidentFindings,
} from '@mira/domain/incident'
import { AppError, fingerprint } from '@mira/runner/guards'
import { auditLog } from '../logs/public.ts'
import { availableForReview } from '../../domain/agent-releases.ts'

const watched = new WeakSet<Connection>()
export function initIncident(db: Connection) {
  installIncident(db)
  if (watched.has(db)) return
  // The ordinary business and gateway endpoints must not release a hold.
  // Only the incident transaction removes its own claim, before restoring the
  // actual scope. An exception rolls back both changes (including on restart).
  db.function('mira_incident_locked', () => {
    throw new AppError('此范围仍由异常处置暂停，请在异常处置中完成复核和授权恢复', 409)
  })
  watchIncidents(db)
  watched.add(db)
}

export type Hold = { kind: IncidentScope; key: string; stamp: string }
export type Incident = IncidentSummary & {
  scope: string
  ownerAccess: string
  reviewerAccess?: string
  policy: IncidentSettings
  history: IncidentEntry[]
  controls: Hold[]
  finding?: keyof typeof incidentFindings
  notified: boolean
}
// No second copy of log payloads or personal case identifiers. Only a
// reference back to the permission-checked event and detector state survive.
export type Fact = {
  id: string
  scope: string
  event: string
  latest: string
  at: number
  updated: number
  route: IncidentRoute
  type: IncidentDestination['type']
  rows: number
  denial: boolean
  outbound: boolean
  reset: boolean
  manual?: boolean
  copy?: CopyState
  demo?: number
}
export type Scan = { position: number; settings: IncidentSettings }
export function scanState(store: Workspace, team: string): Scan {
  const row = governanceQueries(store.db).getIncidentScansPositionBodyByTeam({ team })
  return row
    ? { position: Number(row.position), settings: JSON.parse(String(row.body)) }
    : { position: 0, settings: { revision: 0, minutes: 5, bulk: 100, denials: 3, outbound: 5 } }
}
export function saveScan(store: Workspace, team: string, s: Scan) {
  governanceQueries(store.db).saveIncidentScans({
    team,
    position: s.position,
    body: JSON.stringify(s.settings),
  })
}
export const decodeIncident = (row: Record<string, unknown>) => JSON.parse(String(row.body)) as Incident
export const decodeFact = (row: Record<string, unknown>) => JSON.parse(String(row.body)) as Fact
export function incidentById(store: Workspace, team: string, id: string) {
  const row = governanceQueries(store.db).getIncidentCasesBodyByTeamId({ team, id })
  return row && decodeIncident(row)
}
export function cases(store: Workspace, team: string, onlyOpen = false) {
  return governanceQueries(store.db)
    .listIncidentCasesBodyByTeam({ team, onlyOpen: Number(onlyOpen) })
    .map(decodeIncident)
}
export function saveIncident(store: Workspace, team: string, c: Incident) {
  governanceQueries(store.db).saveIncidentCases({
    team,
    id: c.id,
    scope: c.scope,
    stage: c.stage,
    updated: c.updated,
    body: JSON.stringify(c),
  })
}
export function saveFact(store: Workspace, team: string, f: Fact, incident?: string) {
  governanceQueries(store.db).saveIncidentFacts({
    team,
    id: f.id,
    scope: f.scope,
    at: f.at,
    incident: incident || null,
    event: f.event,
    latest: f.latest,
    body: JSON.stringify(f),
  })
}
export function destinations(store: Workspace, team: string, id: string) {
  return governanceQueries(store.db)
    .listIncidentFactsBodyByTeamIncident({ team, incident: id })
    .map(decodeFact)
}
export const scopeOf = (m: Member) => fingerprint([m.id, m.role, m.access])
export const currentOwner = (t: Space) => t.members.find((m) => m.role === 'owner' && !m.digital)
export function reviewer(t: Space, c: Incident, now = Date.now()) {
  return t.members.find(
    (m) =>
      m.id === c.reviewer &&
      m.id !== c.owner &&
      scopeOf(m) === c.reviewerAccess &&
      availableForReview(t, m, now),
  )
}
export function assigned(t: Space, c: Incident, me: Member) {
  const owner = currentOwner(t)
  return (
    !me.digital &&
    (me.id === owner?.id ||
      (c.stage === 'review' && !!owner && c.ownerAccess === scopeOf(owner) && reviewer(t, c)?.id === me.id))
  )
}
export function handling(c: Incident) {
  c.stage = 'handling'
  delete c.reviewer
  delete c.reviewerAccess
  delete c.finding
}
export function record(store: Workspace, team: string, c: Incident, entry: IncidentEntry) {
  c.rev++
  c.updated = entry.at
  c.paused = c.controls.length
  c.history.push(entry)
  saveIncident(store, team, c)
  auditLog(store, team, entry.by, {
    target: c.id,
    at: entry.at,
    action: '策略决定',
    decision: entry.action,
    status:
      entry.action === 'resumed'
        ? 'resumed'
        : entry.action === 'paused'
          ? 'paused'
          : entry.action === 'approved'
            ? 'approved'
            : entry.action === 'closed'
              ? 'closed'
              : 'done',
    code: c.drill ? 'INCIDENT_DRILL' : 'INCIDENT',
    proof: entry.proof,
    policyVersion: c.rev,
  })
}
export function reconcileAssignments(store: Workspace, t: Space, now: number) {
  const owner = currentOwner(t)
  if (!owner) return false
  let changed = false
  for (const c of cases(store, t.id, true)) {
    const handover = c.ownerAccess !== scopeOf(owner)
    const invalid =
      (c.stage === 'review' || c.stage === 'approved') &&
      !(c.drill && c.reviewer === 'drill') &&
      !reviewer(t, c, now)
    if (!handover && !invalid) continue
    c.owner = owner.id
    c.ownerAccess = scopeOf(owner)
    if (c.stage !== 'new' && c.stage !== 'restored') handling(c)
    record(store, t.id, c, { at: now, by: 'system', action: handover ? 'handover' : 'invalid' })
    changed = true
  }
  return changed
}
