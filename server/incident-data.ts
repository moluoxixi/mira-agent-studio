import type { DatabaseSync } from 'node:sqlite'
import type { Store } from './store.ts'
import type { Member, Space } from '../shared/types.ts'
import type {
  CopyState,
  IncidentDestination,
  IncidentEntry,
  IncidentRoute,
  IncidentSettings,
  IncidentScope,
  IncidentSummary,
  incidentFindings,
} from '../shared/incident.ts'
import { AppError, fingerprint } from './core.ts'
import { auditLog } from './logs-data.ts'
import { availableForReview } from './releases.ts'

export const incidentTables = ['incidentCases', 'incidentFacts', 'incidentScans', 'incidentHolds'] as const
const watched = new WeakSet<DatabaseSync>()
export function initIncident(db: DatabaseSync) {
  db.exec(`
    CREATE TABLE IF NOT EXISTS incidentCases(
      team TEXT NOT NULL,id TEXT NOT NULL,scope TEXT NOT NULL,stage TEXT NOT NULL,
      updated INTEGER NOT NULL,body TEXT NOT NULL,PRIMARY KEY(team,id));
    CREATE INDEX IF NOT EXISTS incident_open ON incidentCases(team,stage,updated);
    CREATE INDEX IF NOT EXISTS incident_scope ON incidentCases(team,scope,updated);
    CREATE TABLE IF NOT EXISTS incidentFacts(
      team TEXT NOT NULL,id TEXT NOT NULL,scope TEXT NOT NULL,at INTEGER NOT NULL,
      incident TEXT,event TEXT NOT NULL,latest TEXT NOT NULL,body TEXT NOT NULL,PRIMARY KEY(team,id));
    CREATE INDEX IF NOT EXISTS incident_window ON incidentFacts(team,scope,at);
    CREATE INDEX IF NOT EXISTS incident_detail ON incidentFacts(team,incident,at);
    CREATE INDEX IF NOT EXISTS incident_event ON incidentFacts(team,event);
    CREATE INDEX IF NOT EXISTS incident_latest ON incidentFacts(team,latest);
    CREATE TABLE IF NOT EXISTS incidentScans(
      team TEXT PRIMARY KEY,position INTEGER NOT NULL,body TEXT NOT NULL);
    CREATE TABLE IF NOT EXISTS incidentHolds(
      team TEXT NOT NULL,kind TEXT NOT NULL,target TEXT NOT NULL,incident TEXT NOT NULL,
      boundary TEXT NOT NULL,PRIMARY KEY(team,kind,target,incident));
    CREATE INDEX IF NOT EXISTS incident_application ON incidentHolds(boundary,kind,target);
  `)
  if (watched.has(db)) return
  // The ordinary business and gateway endpoints must not release a hold.
  // Only the incident transaction removes its own claim, before restoring the
  // actual scope. An exception rolls back both changes (including on restart).
  db.function('mira_incident_locked', () => {
    throw new AppError('此范围仍由异常处置暂停，请在异常处置中完成复核和授权恢复', 409)
  })
  db.exec(`
    CREATE TEMP TRIGGER IF NOT EXISTS incident_stop_guard BEFORE UPDATE OF body ON spaces
    WHEN EXISTS (
      SELECT 1 FROM incidentHolds h WHERE h.team=NEW.id AND h.kind!='application'
        AND NOT EXISTS (SELECT 1 FROM json_each(NEW.body,'$.business.stops') s
          WHERE json_extract(s.value,'$.kind')=h.kind AND json_extract(s.value,'$.key')=h.target)
    ) BEGIN SELECT mira_incident_locked(); END;
    CREATE TEMP TRIGGER IF NOT EXISTS incident_app_guard BEFORE UPDATE OF body ON gatewaySpaces
    WHEN EXISTS (
      SELECT 1 FROM incidentHolds h JOIN json_each(NEW.body,'$.apps') a
        ON json_extract(a.value,'$.id')=h.target
      WHERE h.boundary=NEW.team AND h.kind='application' AND NOT json_extract(a.value,'$.disabled')
    ) BEGIN SELECT mira_incident_locked(); END;
  `)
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
export function scanState(store: Store, team: string): Scan {
  const row = store.db.prepare('SELECT position,body FROM incidentScans WHERE team=?').get(team)
  return row
    ? { position: Number(row.position), settings: JSON.parse(String(row.body)) }
    : { position: 0, settings: { revision: 0, minutes: 5, bulk: 100, denials: 3, outbound: 5 } }
}
export function saveScan(store: Store, team: string, s: Scan) {
  store.db
    .prepare(
      `INSERT INTO incidentScans VALUES(?,?,?) ON CONFLICT(team) DO UPDATE
    SET position=excluded.position,body=excluded.body`,
    )
    .run(team, s.position, JSON.stringify(s.settings))
}
export const decodeIncident = (row: Record<string, unknown>) => JSON.parse(String(row.body)) as Incident
export const decodeFact = (row: Record<string, unknown>) => JSON.parse(String(row.body)) as Fact
export function incidentById(store: Store, team: string, id: string) {
  const row = store.db.prepare('SELECT body FROM incidentCases WHERE team=? AND id=?').get(team, id)
  return row && decodeIncident(row)
}
export function cases(store: Store, team: string, onlyOpen = false) {
  return store.db
    .prepare(
      `SELECT body FROM incidentCases WHERE team=?
    AND (?=0 OR stage!='closed') ORDER BY stage='closed',updated DESC,rowid DESC`,
    )
    .all(team, Number(onlyOpen))
    .map(decodeIncident)
}
export function saveIncident(store: Store, team: string, c: Incident) {
  store.db
    .prepare(
      `INSERT INTO incidentCases VALUES(?,?,?,?,?,?) ON CONFLICT(team,id) DO UPDATE
    SET stage=excluded.stage,updated=excluded.updated,body=excluded.body`,
    )
    .run(team, c.id, c.scope, c.stage, c.updated, JSON.stringify(c))
}
export function saveFact(store: Store, team: string, f: Fact, incident?: string) {
  store.db
    .prepare(
      `INSERT INTO incidentFacts VALUES(?,?,?,?,?,?,?,?) ON CONFLICT(team,id) DO UPDATE
    SET incident=coalesce(excluded.incident,incidentFacts.incident),latest=excluded.latest,body=excluded.body`,
    )
    .run(team, f.id, f.scope, f.at, incident || null, f.event, f.latest, JSON.stringify(f))
}
export function destinations(store: Store, team: string, id: string) {
  return store.db
    .prepare('SELECT body FROM incidentFacts WHERE team=? AND incident=? ORDER BY at,rowid')
    .all(team, id)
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
export function record(store: Store, team: string, c: Incident, entry: IncidentEntry) {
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
export function reconcileAssignments(store: Store, t: Space, now: number) {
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
