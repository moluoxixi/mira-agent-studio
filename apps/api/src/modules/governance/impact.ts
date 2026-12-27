import { installImpact } from '../../infrastructure/storage/schema.ts'
import { governanceQueries } from './repository.generated.ts'
// HTTP sets impactCheck on every supported mutation. Call beginImpact and
// its completion callback within the same Store.atomic transaction. A challenge
// rolls back the transaction before the client is asked to confirm.
import type { Connection } from '../../infrastructure/storage/repository.ts'
import type { Action, Space } from '@mira/domain/types'
import type { Member } from '@mira/contracts/identity'
import type { Workspace } from '../../infrastructure/storage/workspace.ts'
import type { ImpactInbox, ImpactNotice, ImpactRecord } from '@mira/domain/impact'
import type { ImpactItem, ImpactPreview } from '@mira/contracts/impact'
import { allow, check, fingerprint, ids, text, uid } from '../../domain/core.ts'
import { collectImpact, opNames, ownerName, planReferences, type Analysis } from './impact-analysis.ts'
import { accessApi, dueCount } from './impact-access.ts'

export function initImpact(db: Connection) {
  installImpact(db)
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
function persist(store: Workspace, t: Space, user: string, r: Analysis, at = Date.now()) {
  if (!r.items.length && !r.changes.length) return
  const db = store.db
  // Revoking a plan also destroys its former event authorization. Updating the
  // existing row preserves its scheduling identity and mirror ordering.
  if (r.pause.size) {
    const pause = governanceQueries(db).updateStaffPlansDueBodyByTeamId
    for (const id of r.pause) pause({ team: t.id, id })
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
  governanceQueries(db).addImpactEvents({ id: event.id, team: t.id, at, body: JSON.stringify(event) })
  const notify = governanceQueries(db).addImpactNotices
  for (const m of t.members) {
    if (m.digital) continue
    const items = m.role === 'owner' ? r.items : r.owners.get(m.id)
    if (!items?.length) continue
    notify({
      id: uid(),
      team: t.id,
      user: m.id,
      at,
      body: JSON.stringify({ title: r.title, scope: scopeOf(m), items }),
    })
  }
  store.audit(t.id, {
    at,
    by: event.by,
    action: r.title,
    target: '影响记录 ' + event.id,
    detail: '变更 ' + r.changes.length + ' 项，关联 ' + r.items.length + ' 项',
  })
}

export function beginImpact(store: Workspace, user: string, team: Space, x: Action): () => void {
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
function noticeAccess(store: Workspace, team: Space, me: Member) {
  const managed = new Set(team.employees?.filter((e) => e.manager === me.id).map((e) => e.id))
  const assistants = new Set(team.agents.filter((a) => a.owner === me.id).map((a) => a.id))
  const reviews = new Set(
    team.reviews?.filter((r) => r.assigned === me.id || r.user === me.id).map((r) => r.id),
  )
  const plan = governanceQueries(store.db).getStaffPlansEmployeeByTeamId
  const trial = governanceQueries(store.db).getRunsActorAgentByTeamId
  const job = governanceQueries(store.db).getJobsUserReviewerByTeamId
  return ({ kind, id }: ImpactItem) => {
    if (me.role === 'owner') return true
    if (kind === 'employee') return managed.has(id)
    if (kind === 'plan') return managed.has(String(plan({ team: team.id, id })?.employee))
    if (kind === 'version') return assistants.has(id.split('/')[0])
    if (kind === 'review' && reviews.has(id)) return true
    if (kind === 'trial') {
      const r = trial({ team: team.id, id })
      return r?.actor === me.id || assistants.has(String(r?.agent))
    }
    const j = job({ team: team.id, id })
    return j
      ? j.user === me.id || j.reviewer === me.id || managed.has(String(j.user))
      : kind === 'job' && trial({ team: team.id, id })?.actor === me.id
  }
}

function inbox(store: Workspace, team: Space, me: Member, x: Action): ImpactInbox {
  const { db } = store
  const scope = scopeOf(me)
  if (x.op === 'read') {
    const mark = governanceQueries(db).updateImpactNoticesSeenByTeamUserId
    for (const id of ids(x.ids)) mark({ seen: Date.now(), team: team.id, user: me.id, id, scope })
  }
  const notices: ImpactNotice[] = []
  const visible = noticeAccess(store, team, me)
  let unread = 0
  for (const row of governanceQueries(db).scanImpactNoticesByTeamUser({
    team: team.id,
    user: me.id,
    scope,
  })) {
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

export function impactApi(store: Workspace, user: string, x: Action) {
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
