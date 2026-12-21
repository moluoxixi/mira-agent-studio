import type { Store } from '../../infrastructure/storage/store.ts'
import type { Member } from '@mira/contracts/identity'
import type { Space } from '@mira/domain/types'
import type { WorkItem } from '@mira/domain/web'
import type { RetentionPolicy } from '@mira/domain/retention'
import type { Origin } from '@mira/contracts/knowledge'
import type { Kind } from '../quality/public.ts'
import { outstanding, type OperationRecord } from '@mira/domain/business'
import { allow, check, required, text, uid } from '@mira/runner/guards'
import { type StoredPlan, privateScope } from '../staff/public.ts'
import { appendErasure } from '../recovery/public.ts'
import { Changes, planCopies, qualityKey, type Reason, type Targets } from './retention-copies.ts'
import { emptyImpact, RetentionIndex, type Impact } from './retention-index.ts'

const targets = (): Targets => ({
  entire: new Set(),
  impact: emptyImpact(),
  files: new Set(),
  originalMemories: new Set(),
  samples: new Set(),
  runs: new Set(),
})
const day = 86_400_000
function merge(into: Impact, other: Impact) {
  for (const id of other.jobs) into.jobs.add(id)
  for (const id of other.memories) into.memories.add(id)
  for (const group of other.groups) into.groups.add(group)
}
function blocked(impact: Impact): Reason | undefined {
  for (const g of impact.groups) {
    if (g.active || g.running) return 'active'
    if (g.protected) return 'protected'
  }
}

// One pass over origins for the entire sweep, even if a library has many
// superseded revisions. Never match an identically named document elsewhere.
function documentReferences(index: RetentionIndex) {
  type Source = { id: string; version?: number; memory: boolean }
  const links = new Map<string, Source[]>()
  const add = (id: string, refs: Origin[] | undefined, memory: boolean) => {
    for (const ref of refs || []) {
      if (!ref.doc) continue
      const key = JSON.stringify([ref.library, ref.doc])
      const sources = links.get(key) || []
      sources.push({ id, version: ref.version, memory })
      links.set(key, sources)
    }
  }
  for (const j of index.jobs.values()) add(j.id, j.origins, false)
  for (const m of index.memories.values()) {
    add(m.id, m.origins, true)
    add(m.id, m.previousOrigins, true)
  }
  return (library: string, doc: string, version?: number) => {
    const jobs: string[] = [],
      memories: string[] = []
    for (const source of links.get(JSON.stringify([library, doc])) || []) {
      if (version && source.version && source.version !== version) continue
      if (source.memory) memories.push(source.id)
      else jobs.push(source.id)
    }
    return index.expand(emptyImpact(), [], jobs, memories)
  }
}
function catalogCopies(
  store: Store,
  team: string,
  changes: Changes,
  selected: Map<string, Set<number> | 'all'>,
) {
  const db = store.db
  const rows = db
    .prepare(
      `SELECT id,body,json_extract(body,'$.source') AS source,json_extract(body,'$.version') AS version
      FROM catalog WHERE team=? AND json_extract(body,'$.kind')='knowledge' ORDER BY rowid`,
    )
    .iterate(team)
  for (const row of rows) {
    const versions = selected.get(String(row.source))
    if (!versions || (versions !== 'all' && !versions.has(Number(row.version)))) continue
    const id = row.id
    changes.add(
      ['catalog', id, row.body],
      () => db.prepare('DELETE FROM catalog WHERE team=? AND id=?').run(team, id),
      'catalog',
    )
  }
}

type Select = (reason?: Reason) => boolean
function knowledge(
  store: Store,
  team: Space,
  index: RetentionIndex,
  cutoff: number,
  changes: Changes,
  out: Targets,
  select: Select,
) {
  const db = store.db
  const shared = new Set<string>()
  for (const row of db.prepare('SELECT body FROM policyLinks WHERE team=?').iterate(team.id)) {
    const link = JSON.parse(String(row.body))
    for (const doc of link.docs) shared.add(link.library + '/' + doc)
  }
  const references = documentReferences(index)
  const documents = new Map<string, Set<number>>()
  const labels = new Set<string>()
  const drop = db.prepare('DELETE FROM documents WHERE team=? AND service=? AND doc=? AND v=?')
  const rows = db.prepare(`SELECT service,doc,v,meta,body FROM documents
    WHERE team=? AND json_extract(meta,'$.at')<=? ORDER BY service,doc,v`)
  for (const row of rows.iterate(team.id, cutoff)) {
    const library = String(row.service),
      doc = String(row.doc),
      v = Number(row.v)
    const s = team.services.find((b) => b.id === library && b.type === 'knowledge')
    const current = s?.documents?.find((d) => d.id === doc)
    if (
      !s ||
      !current ||
      v >= current.v ||
      s.policy?.link ||
      shared.has(library + '/' + doc) ||
      s.index?.documents.some((d) => d.id === doc && d.v === v) ||
      s.policy?.policies?.find((p) => p.doc === doc)?.editions.some((e) => e.v === v)
    ) {
      select('protected')
      continue
    }
    const impact = references(library, doc, v)
    if (!select(blocked(impact))) continue
    merge(out.impact, impact)
    const label = String(JSON.parse(String(row.meta)).name) + ' v' + v
    labels.add(JSON.stringify([library, doc, label]))
    const versions = documents.get(doc) || new Set<number>()
    versions.add(v)
    documents.set(doc, versions)
    changes.add(['version', library, doc, v, row.meta, row.body], () => drop.run(team.id, library, doc, v))
  }
  if (!documents.size) return
  catalogCopies(store, team.id, changes, documents)
  // The FTS metadata columns are unindexed. Scan them once, then remove only
  // exact historical rows by rowid, never the current or another team's index.
  const passages = db.prepare('DELETE FROM passages WHERE rowid=? AND team=?')
  for (const row of db
    .prepare('SELECT rowid,service,doc,label FROM passages WHERE team=? ORDER BY rowid')
    .iterate(team.id)) {
    if (!labels.has(JSON.stringify([row.service, row.doc, row.label]))) continue
    const id = row.rowid
    changes.add(['passage', id, row.service, row.doc, row.label], () => passages.run(id, team.id), 'indexes')
  }
}

function receipts(
  store: Store,
  team: string,
  index: RetentionIndex,
  cutoff: number,
  changes: Changes,
  out: Targets,
  select: Select,
) {
  const db = store.db
  const rows = db.prepare(`SELECT body FROM operations WHERE team=? AND json_extract(body,'$.updated')<=?
    AND json_extract(body,'$.retentionErased') IS NULL ORDER BY rowid`)
  const update = db.prepare('UPDATE operations SET body=? WHERE team=? AND id=?')
  for (const row of rows.iterate(team, cutoff)) {
    const r = JSON.parse(String(row.body)) as OperationRecord
    if (outstanding(r.state)) {
      select('reconciliation')
      continue
    }
    if (!['done', 'denied', 'unavailable', 'invalid'].includes(r.state)) {
      select('protected')
      continue
    }
    // Only successful tool responses can feed a generated answer. Preserve
    // a confirmed unsent request's existing retry path and original user input.
    const linked = index.expand(emptyImpact(), [], r.state === 'done' ? [r.job] : [])
    if (!select(index.running.has(r.run) ? 'active' : blocked(linked))) continue
    merge(out.impact, linked)
    const {
      id,
      job,
      at,
      updated,
      owner,
      actor,
      agent,
      service,
      tool,
      definition,
      approval,
      approver,
      actorScope,
      staffCase,
      lane,
      version,
      argsHash,
      request,
      rule,
      delegate,
      state,
      checkedBy,
      previous,
      next,
      run,
      trace,
    } = r
    // Retain the idempotency key and the immutable approval/compensation chain.
    // Never erase a pending lookup or cause an expired request to be replayed.
    const minimal: OperationRecord & { retentionErased: true } = {
      team,
      id,
      job,
      at,
      updated,
      owner,
      actor,
      agent,
      service,
      tool,
      definition,
      approval,
      approver,
      actorScope,
      staffCase,
      lane,
      version,
      argsHash,
      request,
      rule,
      delegate,
      state,
      checkedBy,
      previous,
      next,
      run,
      trace,
      retentionErased: true,
    }
    changes.add(['receipt', id, row.body], () => update.run(JSON.stringify(minimal), team, id))
  }
}

function samples(
  store: Store,
  team: string,
  index: RetentionIndex,
  cutoff: number,
  out: Targets,
  select: Select,
) {
  const active = new Set<string>(index.running)
  for (const row of store.db
    .prepare("SELECT id,body FROM quality WHERE team=? AND kind='case'")
    .iterate(team)) {
    const issue = JSON.parse(String(row.body))
    if (!['closed', 'rejected'].includes(issue.status)) {
      active.add(String(row.id))
      for (const report of issue.reports) if (report.run) active.add(report.run)
    }
  }
  for (const row of store.db
    .prepare("SELECT id,body FROM quality WHERE team=? AND kind='assessment'")
    .iterate(team)) {
    const assessment = JSON.parse(String(row.body))
    if (assessment.rounds?.at(-1)?.pending) active.add(String(row.id))
  }
  for (const g of index.groups.values())
    if (g.active || g.running) for (const j of g.jobs) if (j.run) active.add(j.run)
  const rows = store.db.prepare(
    "SELECT kind,id,body FROM quality WHERE team=? AND kind<>'policy' AND updated<=? ORDER BY rowid",
  )
  for (const row of rows.iterate(team, cutoff)) {
    const kind = row.kind as Kind,
      id = String(row.id)
    const value = JSON.parse(String(row.body))
    const busy =
      active.has(id) ||
      active.has(value.run) ||
      (kind === 'batch' && value.results.some((r: { runId: string }) => active.has(r.runId)))
    if (!select(busy ? 'active' : undefined)) continue
    out.samples.add(qualityKey(kind, id))
    if (kind === 'batch') for (const item of value.results) if (item.runId) out.runs.add(item.runId)
  }
  // Legacy one-off test runs have no batch. Their boolean result and test
  // stamp are release proof; the expected/actual strings are sample content.
  for (const r of index.runs.values()) {
    if (!r.hasDetails || r.at > cutoff || r.qualityBatch || r.job || out.runs.has(r.id)) continue
    if (select(active.has(r.id) ? 'active' : undefined)) out.runs.add(r.id)
  }
}

export function planRetention(store: Store, team: Space, policy: RetentionPolicy, at: number) {
  const cutoff = at - policy.days * day
  const changes = new Changes(store, team.id, at)
  const select: Select = (reason) => {
    if (policy.hold && policy.hold.until > at) reason = 'exception'
    if (reason) {
      changes.hold(reason)
      return false
    }
    changes.result.count++
    return true
  }
  const index = new RetentionIndex(store, team),
    out = targets()
  if (policy.kind === 'receipt') receipts(store, team.id, index, cutoff, changes, out, select)
  if (policy.kind === 'knowledge') knowledge(store, team, index, cutoff, changes, out, select)
  if (policy.kind === 'sample') samples(store, team.id, index, cutoff, out, select)
  if (policy.kind === 'chat' || policy.kind === 'business') {
    for (const g of index.groups.values()) {
      if (g.business !== (policy.kind === 'business') || g.updated > cutoff) continue
      const impact = index.expand(emptyImpact(), [g])
      if (!select(policy.keepPinned && g.pinned ? 'pinned' : blocked(impact))) continue
      out.entire.add(g)
      merge(out.impact, impact)
    }
  }
  if (policy.kind === 'attachment') {
    for (const j of index.jobs.values()) {
      if (!j.files || j.updated > cutoff) continue
      const impact = index.expand(emptyImpact(), [], [j.id])
      if (!select(blocked(impact))) continue
      out.files.add(j.id)
      merge(out.impact, impact)
    }
  }
  if (policy.kind === 'memory') {
    for (const m of index.memories.values()) {
      if (m.updated > cutoff) continue
      const impact = index.expand(emptyImpact(), [], [], [m.id])
      if (!select(policy.keepPinned && m.pinned ? 'pinned' : blocked(impact))) continue
      out.originalMemories.add(m.id)
      merge(out.impact, impact)
    }
  }
  planCopies(store, team.id, index, changes, out)
  return changes
}

function atomic(store: Store, fn: () => void) {
  if (store.db.isTransaction) fn()
  else store.atomic(fn)
}
function readSpace(store: Store, team: string): Space {
  const row = required(store.db.prepare('SELECT body FROM spaces WHERE id=?').get(team), '团队不存在')
  return JSON.parse(String(row.body))
}
export function eraseConversation(store: Store, teamId: string, userId: string, sessionId: string) {
  atomic(store, () => {
    const { team, me } = store.space(userId, teamId)
    const id = text(sessionId)
    allow(
      !me.digital &&
        store.db
          .prepare('SELECT 1 FROM conversations WHERE team=? AND user=? AND id=?')
          .get(team.id, userId, id),
      '无法删除此对话',
    )
    const index = new RetentionIndex(store, team)
    const group = required(index.bySession.get(id))
    allow(!group.file && group.jobs.every((j) => j.owner === me.id && !j.assignment), '无法删除此对话')
    const out = targets()
    out.entire.add(group)
    index.expand(out.impact, [group])
    check(!blocked(out.impact), '请先结束未完成的任务，核对尚未确认的远端操作', 409)
    const changes = new Changes(store, team.id, Date.now())
    planCopies(store, team.id, index, changes, out)
    changes.execute()
    store.audit(team.id, {
      at: Date.now(),
      by: me.id,
      action: '删除对话',
      target: '本人对话',
      detail: '已清理关联副本，独立回执和审计依据保留',
    })
    appendErasure(store.db, team.id, 'conversation', [id, ...changes.ids])
  })
}

type Pending = { entire: string[]; jobs: string[]; memories: string[]; runs: string[] }
function running(index: RetentionIndex, out: Targets) {
  for (const g of out.impact.groups) if (g.running) return true
  for (const id of out.runs) if (index.runs.get(id)?.status === 'running') return true
  return false
}
function defer(store: Store, team: string, out: Targets) {
  const pending: Pending = {
    entire: Array.from(out.entire, (g) => g.id),
    jobs: [...out.impact.jobs],
    memories: [...out.impact.memories],
    runs: [...out.runs],
  }
  store.db
    .prepare('INSERT INTO retentionPending VALUES (?,?,?,?)')
    .run(team, uid(), Date.now() + 30000, JSON.stringify(pending))
}
export function processPending(store: Store, team: string, id: string, body: string, now: number) {
  const p = JSON.parse(body) as Pending
  const index = new RetentionIndex(store, readSpace(store, team))
  const out = targets()
  for (const key of p.entire) {
    const g = index.groups.get(key)
    if (g) out.entire.add(g)
  }
  // Rebuild by the former object IDs, never by user: a later membership can
  // have new work under the same account and must not be selected here.
  // A new question can be submitted in the same session after the withdrawn
  // source has become unreadable. Do not erase that independent later answer.
  index.expand(out.impact, [...out.entire], p.jobs, p.memories, new Set(p.jobs))
  out.runs = new Set(p.runs)
  if (running(index, out)) {
    store.db.prepare('UPDATE retentionPending SET due=? WHERE team=? AND id=?').run(now + 30000, team, id)
    return
  }
  const changes = new Changes(store, team, now)
  planCopies(store, team, index, changes, out)
  changes.execute()
  store.db.prepare('DELETE FROM retentionPending WHERE team=? AND id=?').run(team, id)
  store.audit(team, {
    at: now,
    by: '系统',
    action: '完成延后清理',
    target: '已撤权资料',
    detail: '运行已结束，清除受影响副本',
  })
  appendErasure(store.db, team, 'deferred', [id, ...changes.ids])
}

export function documentRemoved(store: Store, teamId: string, library: string, doc: string) {
  atomic(store, () => {
    const team = readSpace(store, teamId)
    check(
      !team.services.find((s) => s.id === library)?.documents?.some((d) => d.id === doc),
      '请先撤下原文档',
      409,
    )
    const index = new RetentionIndex(store, team)
    const changes = new Changes(store, team.id, Date.now())
    const out = targets()
    out.impact = documentReferences(index)(library, doc)
    catalogCopies(store, team.id, changes, new Map([[doc, 'all']]))
    // An active task must not delay unrelated readers' cleanup. Revoking a
    // source also invalidates derived memory immediately, including for workers.
    const later = targets()
    for (const g of out.impact.groups) {
      if (!g.running) continue
      out.impact.groups.delete(g)
      for (const j of g.jobs) if (out.impact.jobs.delete(j.id)) later.impact.jobs.add(j.id)
    }
    if (later.impact.jobs.size) defer(store, team.id, later)
    planCopies(store, team.id, index, changes, out)
    changes.execute()
    appendErasure(store.db, team.id, 'knowledge', [library, doc, ...changes.ids])
  })
}

function disableOldAccess(store: Store, team: Space, user: string, index: RetentionIndex) {
  const db = store.db
  // A removed recipient must never be added back by an old repeating plan.
  const plans = db.prepare('SELECT body FROM staffPlans WHERE team=?').all(team.id)
  for (const row of plans) {
    const plan = JSON.parse(String(row.body)) as StoredPlan
    if (plan.by !== user && !plan.recipients?.some((m) => m.id === user)) continue
    plan.recipients = plan.recipients?.filter((m) => m.id !== user)
    plan.active = false
    plan.rev++
    plan.error = '办理人或接收人已离开团队，请核对计划后重新启用'
    delete plan.epoch
    delete plan.eventKey
    db.prepare('UPDATE staffPlans SET body=?,due=NULL WHERE team=? AND id=?').run(
      JSON.stringify(plan),
      team.id,
      plan.id,
    )
  }
  for (const c of index.files.values()) {
    if (c.lane !== 'post' || !c.recipients?.some((m) => m.id === user)) continue
    c.rev++
    c.recipients = c.recipients.filter((m) => m.id !== user)
    db.prepare('UPDATE staffCases SET body=? WHERE team=? AND id=?').run(JSON.stringify(c), team.id, c.id)
  }
  // Invalidate outstanding decisions, never rewrite the approval in an
  // operation that was already dispatched or an immutable audit event.
  for (const row of db
    .prepare(
      `SELECT body FROM jobs WHERE team=? AND status IN ('scheduled','queued','approval','paused','error')
    AND (json_extract(body,'$.approvedBy')=? OR json_extract(body,'$.approvalSeal.by')=?
    OR json_extract(body,'$.assignedReviewer')=? OR EXISTS(SELECT 1 FROM json_each(body,'$.progress.steps')
      WHERE json_extract(value,'$.approvedBy')=?))`,
    )
    .all(team.id, user, user, user, user)) {
    const job = JSON.parse(String(row.body)) as WorkItem
    if (job.assignedReviewer === user) {
      delete job.assignedReviewer
      delete job.deadline
    }
    if (job.approvedBy === user || job.approvalSeal?.by === user) {
      delete job.approvedBy
      delete job.approvalSeal
    }
    for (const step of job.progress?.steps || [])
      if (step.approvedBy === user && step.status === 'ready') {
        step.status = 'expired'
        delete step.approvedBy
        delete step.approvedAt
      }
    job.updated = Math.max(Date.now(), job.updated + 1)
    db.prepare('UPDATE jobs SET body=?,updated=? WHERE team=? AND id=?').run(
      JSON.stringify(job),
      job.updated,
      team.id,
      job.id,
    )
  }
  db.prepare('DELETE FROM skillDrafts WHERE team=? AND user=?').run(team.id, user)
  db.prepare('DELETE FROM skillReceipts WHERE team=? AND user=?').run(team.id, user)
  for (const table of ['inboxHandovers', 'inboxReceipts']) {
    if (db.prepare("SELECT 1 FROM sqlite_master WHERE type='table' AND name=?").get(table))
      db.prepare('DELETE FROM ' + table + ' WHERE team=? AND user=?').run(team.id, user)
  }
  if (team.prompts?.some((p) => p.owner === user && p.scope === 'personal')) {
    team.prompts = team.prompts.filter((p) => p.owner !== user || p.scope !== 'personal')
    store.write(team)
  }
}

export function memberDeparted(store: Store, teamId: string, userId: string, previous?: Member) {
  atomic(store, () => {
    const team = readSpace(store, teamId)
    const user = text(userId)
    check(
      !team.members.some((m) => m.id === user) && (!previous || (previous.id === user && !previous.digital)),
      '请在成员离开团队后清理私人资料',
      409,
    )
    const index = new RetentionIndex(store, team)
    const scopes = new Set<string>()
    if (previous) scopes.add(privateScope(previous))
    for (const j of index.jobs.values())
      if (j.assignment?.lane === 'personal' && j.assignment.by === user) scopes.add(j.assignment.access)
    for (const m of index.memories.values())
      if (m.lane === 'personal' && m.confirmedBy === user) scopes.add(m.scope)
    const ownScope = (value: string) =>
      scopes.has(value) || (value.startsWith('sealed:') && scopes.has(value.split(':').at(-1)!))
    const out = targets(),
      later = targets()
    out.departed = user
    for (const g of index.groups.values()) {
      if (g.file?.lane === 'post') continue
      const own =
        (g.file && ownScope(g.file.scope)) ||
        [...g.sessions].some((id) => index.sessions.get(id)?.user === user) ||
        g.jobs.some(
          (j) => j.owner === user || (j.assignment?.lane === 'personal' && j.assignment.by === user),
        )
      if (!own) continue
      const impact = index.expand(emptyImpact(), [g])
      const target = [...impact.groups].some((v) => v.running) ? later : out
      target.entire.add(g)
      merge(target.impact, impact)
    }
    for (const m of index.memories.values()) {
      if (m.lane !== 'personal' || (!ownScope(m.scope) && m.confirmedBy !== user)) continue
      const impact = index.expand(emptyImpact(), [], [], [m.id])
      if ([...impact.groups].some((g) => g.running)) {
        merge(later.impact, impact)
        // Removal immediately invalidates memory lookup, even while a worker
        // is releasing its sandbox. It cannot authorize a final delivery.
        out.impact.memories.add(m.id)
      } else merge(out.impact, impact)
    }
    for (const r of index.runs.values()) {
      if (r.user !== user || r.job || r.qualityKind) continue
      const target = r.status === 'running' ? later : out
      target.runs.add(r.id)
    }
    disableOldAccess(store, team, user, index)
    const changes = new Changes(store, team.id, Date.now())
    planCopies(store, team.id, index, changes, out)
    changes.execute()
    if (later.entire.size || later.impact.jobs.size || later.runs.size) defer(store, team.id, later)
    store.audit(team.id, {
      at: Date.now(),
      by: '系统',
      action: '成员离开后清理',
      target: '私人资料与授权',
      detail: '在途任务停止后收尾，岗位资料和必要回执保留',
    })
    appendErasure(store.db, team.id, 'member', [user, ...changes.ids])
  })
}
