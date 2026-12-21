// HTTP sets impactCheck on every supported mutation. Call beginImpact and
// its completion callback within the same Store.atomic transaction. A challenge
// rolls back the transaction before the client is asked to confirm.
import type { DatabaseSync } from 'node:sqlite'
import type { Action, Space } from '@mira/domain/types'
import type { Member } from '@mira/contracts/identity'
import type { Store } from '../../infrastructure/storage/store.ts'
import type { ImpactInbox, ImpactNotice, ImpactRecord } from '@mira/domain/impact'
import type { ImpactItem, ImpactPreview } from '@mira/contracts/impact'
import { allow, check, fingerprint, ids, text, uid } from '../../domain/core.ts'
import { collectImpact, opNames, ownerName, planReferences, type Analysis } from './impact-analysis.ts'
import { accessApi, dueCount } from './impact-access.ts'

export function initImpact(db: DatabaseSync) {
  db.exec(`
    CREATE TABLE IF NOT EXISTS impactEvents(id TEXT PRIMARY KEY,team TEXT,at INTEGER,body TEXT);
    CREATE INDEX IF NOT EXISTS impact_events_team ON impactEvents(team,at);
    CREATE TABLE IF NOT EXISTS impactNotices(id TEXT PRIMARY KEY,team TEXT,user TEXT,at INTEGER,seen INTEGER,body TEXT);
    CREATE INDEX IF NOT EXISTS impact_notices_user ON impactNotices(team,user,seen,at);
    CREATE TABLE IF NOT EXISTS impactReviews(team TEXT,grantId TEXT,at INTEGER,body TEXT,PRIMARY KEY(team,grantId));
  `)
}

export class ImpactRequired extends Error {
  readonly status = 409
  preview: ImpactPreview
  constructor(preview: ImpactPreview) {
    super(preview.changed ? '依赖或授权已变化，请核对最新清单后重新确认' : '请先核对本次变更影响')
    this.preview = preview
  }
}

let signingContext: string | undefined
function challenge(t: Space, user: string, x: Action, r: Analysis) {
  const required = x.impactCheck === true || x.impactLock !== undefined || x.previewOnly === true
  if (!required || x.op === 'stop' || (x.op === 'status' && ['paused', 'retired'].includes(x.status))) return
  if (!r.items.length && x.impactLock === undefined && x.previewOnly !== true) return
  // Bind the exact submitted intent, viewer, old versions, concrete effects and
  // discovery output. Never store the submitted document, API key or settings.
  const intent = { ...x, impactCheck: undefined, impactLock: undefined, previewOnly: undefined }
  const actor = t.members.find((m) => m.id === user && !m.digital)
  const lock = fingerprint([
    (signingContext ??= uid()),
    t.id,
    user,
    actor?.role,
    actor?.access,
    intent,
    r.tokens,
    r.changes,
    r.items,
  ])
  if (x.impactLock === lock && x.previewOnly !== true) return
  const visible = actor?.role === 'owner'
  throw new ImpactRequired({
    lock,
    changed: x.impactLock !== undefined,
    title: r.title,
    items: visible ? r.items : [],
    changes: visible ? r.changes : [],
  })
}

const scopeOf = (m: Member) => fingerprint([m.id, m.role, m.access])
function persist(store: Store, t: Space, user: string, r: Analysis, at = Date.now()) {
  if (!r.items.length && !r.changes.length) return
  const db = store.db
  // Revoking a plan also destroys its former event authorization. Updating the
  // existing row preserves its scheduling identity and mirror ordering.
  if (r.pause.size) {
    const pause = db.prepare(`UPDATE staffPlans SET due=NULL,body=json_remove(json_set(body,
      '$.active',json('false'),'$.rev',json_extract(body,'$.rev')+1,
      '$.error','依赖或岗位授权已变更，请核对后手动启用'),'$.epoch','$.eventKey')
      WHERE team=? AND id=? AND json_extract(body,'$.active')=1`)
    for (const id of r.pause) pause.run(t.id, id)
  }
  const actor = t.members.find((m) => m.id === user && !m.digital)
  const event: ImpactRecord = {
    id: uid(),
    at,
    by: actor ? ownerName(t, actor.id) : '部署管理员',
    title: r.title,
    changes: r.changes,
    items: r.items,
    codes: [...r.codes],
  }
  db.prepare('INSERT INTO impactEvents VALUES(?,?,?,?)').run(event.id, t.id, at, JSON.stringify(event))
  const notify = db.prepare('INSERT INTO impactNotices VALUES(?,?,?,?,NULL,?)')
  for (const m of t.members) {
    if (m.digital) continue
    const items = m.role === 'owner' ? r.items : r.owners.get(m.id)
    if (!items?.length) continue
    notify.run(uid(), t.id, m.id, at, JSON.stringify({ title: r.title, scope: scopeOf(m), items }))
  }
  store.audit(t.id, {
    at,
    by: event.by,
    action: r.title,
    target: '影响记录 ' + event.id,
    detail: '变更 ' + r.changes.length + ' 项，关联 ' + r.items.length + ' 项',
  })
}

export function beginImpact(store: Store, user: string, team: Space, x: Action): () => void {
  if (!Object.hasOwn(opNames, x.op)) return () => {}
  const staffChange = ['profile', 'handover', 'status'].includes(x.op)
  // Staff.suspend may cancel a live worker. Never run it as a preview, even
  // inside a database transaction. Only the current owner may see this path.
  if (staffChange) {
    allow(team.members.some((m) => m.id === user && !m.digital && m.role === 'owner'))
    const report = collectImpact(store, team, team, x)
    challenge(team, user, x, report)
    return () => persist(store, team, user, report)
  }
  const before = structuredClone(team)
  const plans = x.op === 'stop' ? planReferences(store, team.id) : undefined
  if (x.op.startsWith('connector.')) before.directory = store.registry.directory(team.id)
  return () => {
    const report = collectImpact(store, before, team, x, undefined, plans)
    challenge(before, user, x, report)
    if (report.items.length) persist(store, team, user, report)
  }
}

// Responsibility can change without changing the user's team role. A previous
// supervisor cannot keep following a plan after handover via an old notice.
function noticeAccess(store: Store, team: Space, me: Member) {
  const managed = new Set(team.employees?.filter((e) => e.manager === me.id).map((e) => e.id))
  const assistants = new Set(team.agents.filter((a) => a.owner === me.id).map((a) => a.id))
  const reviews = new Set(
    team.reviews?.filter((r) => r.assigned === me.id || r.user === me.id).map((r) => r.id),
  )
  const plan = store.db.prepare('SELECT employee FROM staffPlans WHERE team=? AND id=?')
  const trial = store.db
    .prepare(`SELECT json_extract(body,'$.user') AS actor,json_extract(body,'$.agentId') AS agent
    FROM runs WHERE team=? AND id=? AND json_extract(body,'$.staffCase') IS NULL`)
  const job = store.db.prepare(`SELECT user,json_extract(body,'$.assignedReviewer') AS reviewer
    FROM jobs WHERE team=? AND id=? AND (json_extract(body,'$.assignment') IS NULL
      OR json_extract(body,'$.assignment.lane')='post')`)
  return ({ kind, id }: ImpactItem) => {
    if (me.role === 'owner') return true
    if (kind === 'employee') return managed.has(id)
    if (kind === 'plan') return managed.has(String(plan.get(team.id, id)?.employee))
    if (kind === 'version') return assistants.has(id.split('/')[0])
    if (kind === 'review' && reviews.has(id)) return true
    if (kind === 'trial') {
      const r = trial.get(team.id, id)
      return r?.actor === me.id || assistants.has(String(r?.agent))
    }
    const j = job.get(team.id, id)
    return j
      ? j.user === me.id || j.reviewer === me.id || managed.has(String(j.user))
      : kind === 'job' && trial.get(team.id, id)?.actor === me.id
  }
}

function inbox(store: Store, team: Space, me: Member, x: Action): ImpactInbox {
  const { db } = store
  const scope = scopeOf(me)
  if (x.op === 'read') {
    const mark = db.prepare(`UPDATE impactNotices SET seen=? WHERE team=? AND user=? AND id=?
      AND seen IS NULL AND json_extract(body,'$.scope')=?`)
    for (const id of ids(x.ids)) mark.run(Date.now(), team.id, me.id, id, scope)
  }
  const notices: ImpactNotice[] = []
  const visible = noticeAccess(store, team, me)
  let unread = 0
  for (const row of db
    .prepare(
      `SELECT id,at,seen,body FROM impactNotices WHERE team=?
    AND user=? AND json_extract(body,'$.scope')=? ORDER BY seen IS NULL DESC,at DESC,rowid DESC`,
    )
    .iterate(team.id, me.id, scope)) {
    if (notices.length >= 60 && row.seen != null) break
    const notice = JSON.parse(String(row.body)) as Pick<ImpactNotice, 'title' | 'items'>
    const items = notice.items.filter(visible)
    if (!items.length) continue
    if (row.seen == null) unread++
    if (notices.length < 60)
      notices.push({
        id: String(row.id),
        at: Number(row.at),
        title: notice.title,
        items,
        seen: row.seen != null,
      })
  }
  return { notices, unread, due: me.role === 'owner' ? dueCount(store, team) : 0 }
}

export function impactApi(store: Store, user: string, x: Action) {
  return store.atomic(() => {
    const { team, me } = store.space(user, text(x.team))
    allow(!me.digital)
    if (x.op === 'notices' || x.op === 'read') return inbox(store, team, me, x)
    allow(me.role === 'owner', '只有团队管理员可复核岗位授权')
    check(['list', 'review', 'revoke', 'history'].includes(x.op), '请选择有效的权限管理操作')
    return accessApi(store, team, me, x, (report) => {
      if (x.op === 'revoke') challenge(team, user, { ...x, impactCheck: true }, report)
      persist(store, team, user, report)
    })
  })
}
