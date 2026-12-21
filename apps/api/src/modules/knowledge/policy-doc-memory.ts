import type { Origin } from '@mira/contracts/knowledge'
import { effectiveEdition, type MemoryReviewRow, type ReviewMemory } from '@mira/domain/policy-doc'
import type { Employee, StaffCase } from '@mira/domain/staff'
import type { Action, Space } from '@mira/domain/types'
import type { Member } from '@mira/contracts/identity'
import type { WorkItem } from '@mira/domain/web'
import { allow, check, number, required, text } from '../../domain/core.ts'
import { jobSourcesVisible, libraryScope, mergeOrigins, sourcesAvailable } from './library-access.ts'
import { conflictingMemoryRule, paragraph, sentences } from './policy-doc-facts.ts'
import { original, policyText } from './policy-doc-source.ts'
import { current, laneFor, manages, privateScope, staffOf, visible, version } from '../staff/public.ts'
import type { Store } from '../../infrastructure/storage/store.ts'

const day = 86400000
export function reviewDate(value?: unknown) {
  const now = Date.now()
  return value === undefined ? now + 90 * day : number(value, now + 366 * day, now + 1000)
}
export function storedMemories(store: Store, team: string, employee: string, scope: string) {
  return store.db
    .prepare('SELECT body FROM staffMemories WHERE team=? AND employee=? AND lane=? ORDER BY rowid DESC')
    .all(team, employee, scope)
    .map((row) => JSON.parse(String(row.body)) as ReviewMemory)
    .filter((m) => m.lane === (scope === 'post' ? 'post' : 'personal'))
    .sort((a, b) => Number(b.pinned) - Number(a.pinned) || b.updated - a.updated)
}
// Follow persisted source jobs, including prior turns and the exact memory
// revisions used to produce them. A removed or inaccessible parent cannot be
// recovered through a summary saved as another memory in the same lane.
function attachedMemories(store: Store, team: Space, e: Employee, scope: string, viewer?: string) {
  if (!current(e)) return []
  const all = storedMemories(store, team.id, e.id, scope)
  const byId = new Map(all.map((m) => [m.id, m]))
  const seen = new Map<string, boolean>()
  const principals = viewer ? [e.id, viewer] : [e.id]
  function attached(m: ReviewMemory): boolean {
    if (seen.has(m.id)) return !!seen.get(m.id)
    // Mark in progress before following another memory to reject cycles.
    seen.set(m.id, false)
    if (
      m.lane === 'personal' &&
      (e.status !== 'active' || (e.sealedThrough && (m.staffRev || 0) <= e.sealedThrough))
    )
      return false
    const chain = new Set<string>()
    let jobId = m.sourceJob
    while (jobId) {
      if (chain.has(jobId)) return false
      chain.add(jobId)
      const row = store.db
        .prepare(
          'SELECT j.body,c.body AS caseBody FROM jobs j JOIN staffCases c ON c.id=? AND c.team=j.team AND c.employee=j.user WHERE j.team=? AND j.user=? AND j.id=? AND c.lane=?',
        )
        .get(m.sourceCase || '', team.id, e.id, jobId, scope)
      if (!row) return false
      const job = JSON.parse(String(row.body)) as WorkItem
      const a = job.assignment
      if (
        !a ||
        job.owner !== e.id ||
        job.status !== 'done' ||
        job.withheld ||
        a.caseId !== m.sourceCase ||
        a.lane !== m.lane ||
        a.rev <= (e.sealedThrough || 0) ||
        !jobSourcesVisible(team, job, viewer)
      )
        return false
      if (a.lane === 'personal') {
        const c = JSON.parse(String(row.caseBody)) as StaffCase
        if (!a.until || Math.min(a.until, c.delegatedUntil ?? c.deadline) <= Date.now() || a.access !== scope)
          return false
      }
      for (const pin of a.memories) {
        const source = byId.get(pin.id)
        if (
          !source ||
          source.rev !== pin.rev ||
          !attached(source) ||
          reviewReason(store, team, source, principals)
        )
          return false
      }
      jobId = a.previous
    }
    seen.set(m.id, true)
    return true
  }
  return all.filter(attached)
}
export function reviewReason(store: Store, team: Space, m: ReviewMemory, principals: string[]) {
  if (!sourcesAvailable(team, m.origins || [], principals)) return '来源已换版、过期或撤权'
  if (conflictingMemoryRule(store, team, principals, m.origins || [])) return '制度冲突或无法核实原文'
  if ((m.reviewBy ?? m.updated + 90 * day) <= Date.now()) return '已到复核期限'
  // Personal notes are not an alternative source of approval thresholds.
  if (
    /\d[\d,，.]*\s*元/.test(m.text) &&
    /上限|限额|审批|门槛|放行|报销/.test(m.text) &&
    !m.origins?.some((o) => o.scope && o.topic)
  )
    return '金额规则缺少现行制度依据'
  return ''
}

// A review may discard outdated clauses. It cannot turn an old amount or an
// appended instruction into approved knowledge by attaching a valid citation.
export function confirmWording(store: Store, team: Space, refs: Origin[], value: string, changed = false) {
  const allowed = new Set<string>()
  let formal = false
  for (const ref of refs) {
    const local = required(team.services.find((s) => s.id === ref.library))
    const source = local.policy?.link ? original(local) : { team, service: local }
    const rule = source.service.policy?.policies?.find((p) => p.doc === ref.doc)
    if (!rule && !changed) continue
    const part = paragraph(
      store,
      source.team.id,
      source.service.id,
      required(ref.doc),
      required(ref.version),
      Number(ref.part || 1),
    )
    if (rule) {
      formal = true
      const e = required(effectiveEdition(rule))
      allowed.add(required(sentences(part)[e.sentence - 1]))
    } else for (const line of sentences(part)) allowed.add(line)
  }
  if (changed || formal) {
    const saved = sentences(value)
    check(saved.length && saved.every((s) => allowed.has(s)), '请仅保留现行条款原句或最新段落中的原句')
  }
}
export function recallableMemories(
  store: Store,
  t: string,
  employee: string,
  scope: string,
  viewer?: string,
) {
  const team = store.space(employee, t).team
  const staff = staffOf(team, employee)
  const actor =
    scope === 'post' ? undefined : team.members.find((m) => !m.digital && privateScope(m) === scope)
  if (scope !== 'post' && (!actor || !visible(actor, staff))) return []
  return attachedMemories(store, team, staff, scope, viewer || actor?.id).filter(
    (m) => !reviewReason(store, team, m, [employee, ...(actor ? [actor.id] : [])]),
  )
}

function replacements(team: Space, origins: Origin[]): Origin[] {
  return mergeOrigins(
    origins.map((ref) => {
      const local = required(team.services.find((s) => s.id === ref.library))
      const s = local.policy?.link ? original(local).service : local
      const doc = required(s.documents?.find((d) => d.id === ref.doc))
      const rule = s.policy?.policies?.find((r) => r.doc === doc.id)
      if (!rule) return { ...ref, version: doc.v }
      const edition = required(effectiveEdition(rule))
      return {
        ...ref,
        version: edition.v,
        part: String(edition.part),
        topic: edition.topic,
        scope: edition.scope,
      }
    }),
  )
}
export function memoryRows(store: Store, team: Space, me: Member): MemoryReviewRow[] {
  const result: MemoryReviewRow[] = []
  for (const e of team.employees || []) {
    if (!visible(me, e) || !current(e)) continue
    for (const scope of [privateScope(me), ...(manages(me, e) ? ['post'] : [])]) {
      for (const m of attachedMemories(store, team, e, scope, me.id)) {
        const origins = m.origins || []
        const principals = [me.id, e.id]
        if (!sourcesAvailable(team, origins, principals, 'history')) continue
        let latest: Origin[] = []
        let canConfirm = true
        try {
          latest = replacements(team, origins)
          for (const ref of latest) {
            const s = required(team.services.find((s) => s.id === ref.library))
            const docs = libraryScope(team, s, [me.id], 'read')
            allow(ref.doc && (!docs || docs.includes(ref.doc)))
          }
          allow(sourcesAvailable(team, latest, principals))
          allow(!conflictingMemoryRule(store, team, principals, latest))
        } catch {
          canConfirm = false
        }
        const reason = reviewReason(store, team, m, principals)
        result.push({
          id: m.id,
          staff: e.id,
          name: e.name,
          lane: m.lane,
          rev: m.rev,
          text: m.text,
          reviewBy: m.reviewBy ?? m.updated + 90 * day,
          confirmedBy: m.confirmedBy,
          confirmedAt: m.confirmedAt,
          reason,
          origins,
          replacements: latest,
          canConfirm,
          previousOrigins:
            m.previousOrigins && sourcesAvailable(team, m.previousOrigins, principals, 'history')
              ? m.previousOrigins
              : undefined,
        })
      }
    }
  }
  return result
}

export function reviewMemory(store: Store, team: Space, me: Member, x: Action) {
  const e = staffOf(team, text(x.staff))
  const scope = laneFor(me, e, x.lane)
  const row = required(
    memoryRows(store, team, me).find((r) => r.id === x.id && r.staff === e.id && r.lane === x.lane),
    '没有可复核的这条记忆',
  )
  version(row.rev, x)
  const all = storedMemories(store, team.id, e.id, scope)
  const m = required(all.find((m) => m.id === row.id))
  if (x.op === 'discardMemory') {
    store.db
      .prepare('DELETE FROM staffMemories WHERE team=? AND employee=? AND lane=? AND id=?')
      .run(team.id, e.id, scope, m.id)
  } else {
    allow(row.canConfirm && x.confirmed === true, '请核对最新原文并显式确认')
    check(
      JSON.stringify(row.replacements) === JSON.stringify(x.replacements),
      '来源已变化，请刷新后重新复核',
      409,
    )
    const content = policyText(x.text, 500)
    check(!all.some((a) => a.id !== m.id && a.text === content), '该记忆已存在')
    confirmWording(
      store,
      team,
      row.replacements,
      content,
      row.origins.some((ref, i) => ref.version !== row.replacements[i]?.version),
    )
    m.previousOrigins = m.origins
    m.origins = row.replacements
    m.text = content
    m.reviewBy = reviewDate(x.reviewBy)
    m.confirmedBy = me.id
    m.updated = m.confirmedAt = Date.now()
    m.rev++
    check(
      !reviewReason(store, team, m, [me.id, e.id]),
      '复核后仍缺少有效依据，请删除旧记忆并从已核验任务重新保存',
    )
    store.db
      .prepare('UPDATE staffMemories SET body=? WHERE team=? AND employee=? AND lane=? AND id=?')
      .run(JSON.stringify(m), team.id, e.id, scope, m.id)
  }
  store.revision++
  store.audit(team.id, {
    at: Date.now(),
    by: me.name,
    action: x.op === 'discardMemory' ? '移除待复核记忆' : '复核长期记忆',
    target: e.code,
    detail: m.id,
  })
  return { id: m.id }
}
