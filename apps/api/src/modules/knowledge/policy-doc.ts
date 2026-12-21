// Store constructor: initPolicyDoc(db). Mirror both tables in the central profile.
// Store.space: bindPolicySources(this, team) before returning the internal team.
// POST /api/policyDoc: policyDocApi(store, user, action). Flush writes before replying.
// Runtime and job resume: assertPolicyCurrent(store, team, principals, origins,
//   { libraries: string[], question: string, operation: boolean }).
// After generation: verifyPolicyAnswer(store, team, principals, question, answer,
//   origins, libraries) returns PolicyVerification | undefined (no formal source).
// The read projection uses jobSourcesVisible. Reuse uses jobSourcesCurrent.
// Notifications: policyTodos(store, user, teamId) returns PolicyTodo[].
export { initPolicyDoc, bindPolicySources } from './policy-doc-source.ts'
export { assertPolicyCurrent, verifyPolicyAnswer } from './policy-doc-facts.ts'
export { jobSourcesCurrent } from './library-access.ts'
import type { Action, Space } from '@mira/domain/types'
import type { Member } from '@mira/contracts/identity'
import type { Service } from '@mira/contracts/mcp'
import type { WorkItem } from '@mira/domain/web'
import { isLibrary, libraryEpoch } from '@mira/domain/knowledge'
import {
  effectiveEdition,
  issueLabels,
  type PolicyBoard,
  type PolicyIssue,
  type PolicyTodo,
} from '@mira/domain/policy-doc'
import type { PolicyDocument, PolicyEdition } from '@mira/contracts/policies'
import { allow, check, number, required, text } from '../../domain/core.ts'
import {
  libraryScope,
  jobOrigins,
  jobSourcesCurrent,
  jobSourcesVisible,
  mergeOrigins,
  projectedLibrary,
  sourcesAvailable,
} from './library-access.ts'
import { missingPolicy, paragraph, sentences, verifyPolicyAnswer } from './policy-doc-facts.ts'
import { linkAction, linkViews } from './policy-doc-links.ts'
import { memoryRows, reviewMemory } from './policy-doc-memory.ts'
import { original, policyText } from './policy-doc-source.ts'
import { current, person, postVisible, privateScope, visible } from '../staff/public.ts'
import type { Store } from '../../infrastructure/storage/store.ts'

function mayRead(team: Space, s: Service, id: string, doc?: string) {
  try {
    const docs = libraryScope(team, s, [id], 'read')
    return !docs || (doc ? docs.includes(doc) : !!docs.length)
  } catch {
    return false
  }
}
function registerEdition(store: Store, team: Space, me: Member, s: Service, x: Action) {
  allow(
    !s.homeTeam && s.type === 'knowledge' && !s.policy?.link && !s.index?.active,
    '只可在原库本地管理制度',
  )
  const policy = required(s.policy, '请先设置人员授权')
  const doc = required(s.documents?.find((d) => d.id === x.doc))
  check(
    x.v === doc.v && x.revision === policy.revision && x.at === s.at,
    '文档或授权已更新，请刷新后再操作',
    409,
  )
  allow(mayRead(team, s, me.id, doc.id), '请先申请此文档的原文权限')
  policy.policies ??= []
  let p = policy.policies.find((r) => r.doc === doc.id)
  const now = Date.now()
  let version = doc.v
  let action = ''
  if (x.op === 'submit') {
    allow(me.role === 'owner' || p?.owner === me.id, '仅管理员或指定知识负责人能送审')
    if (!policy.custody) {
      check(x.reason === 'missing' || x.reason === 'unavailable', '请说明原库缺失或长期不能满足要求的情况')
      policy.custody = { reason: x.reason, record: policyText(x.record, 80), by: me.id, at: now }
    }
    const owner = person(team, text(x.owner))
    const approver = person(team, text(x.approver))
    allow(approver.id !== me.id && approver.id !== owner.id, '审批人须与提交人和知识负责人不同')
    allow(
      [owner, approver].every((m) => mayRead(team, s, m.id, doc.id)),
      '负责人和审批人都需要本版本的原文权限',
    )
    if (!p) {
      p = { doc: doc.id, owner: owner.id, approver: approver.id, editions: [] }
      policy.policies.push(p)
    }
    allow(
      me.role === 'owner' || (owner.id === p.owner && approver.id === p.approver),
      '只有管理员能调整负责人和审批人',
    )
    check(
      !p.editions.some((e) => e.v === doc.v && (!e.decision || e.decision === 'approved')),
      '本版已提交，修改请先保存新版本',
    )
    const part = number(x.part, doc.chunks)
    const lines = sentences(paragraph(store, team.id, s.id, doc.id, doc.v, part))
    const sentence = number(x.sentence, lines.length)
    const line = lines[sentence - 1]
    const topic = policyText(x.topic, 48)
    const scope = policyText(x.scope, 48)
    check(
      line.includes(topic) && (scope === '全团队' || line.includes(scope)),
      '请选择包含主题和适用范围的原句，全团队通用条款可填写“全团队”',
    )
    const from = number(x.from, now + 10 * 366 * 86400000)
    const until = number(x.until, now + 20 * 366 * 86400000, Math.max(from, now) + 1000)
    const e: PolicyEdition = {
      doc: doc.id,
      v: doc.v,
      meta: doc,
      topic,
      scope,
      part,
      sentence,
      from,
      until,
      owner: owner.id,
      approver: approver.id,
      submittedBy: me.id,
      submitted: now,
    }
    p.owner = owner.id
    p.approver = approver.id
    p.editions.push(e)
    action = '制度送审'
  } else if (x.op === 'retire') {
    const rule = required(p)
    const edition = required(effectiveEdition(rule), '没有正在生效的版本')
    allow(me.role === 'owner' || me.id === edition.approver, '仅管理员或本版审批人可停止适用')
    check(x.confirmed === true && edition.submitted === x.submitted, '请核对当前版本并确认停止适用', 409)
    edition.reason = policyText(x.reason, 160)
    edition.endedBy = me.id
    edition.originalUntil = edition.until
    version = edition.v
    edition.until = now
    action = '提前停止制度适用'
  } else {
    const rule = required(p)
    const edition = required(
      rule.editions.find((e) => e.v === doc.v && !e.decision && e.submitted === x.submitted),
      '申请已更新或已处理',
    )
    if (x.op === 'withdraw') {
      allow(me.role === 'owner' || me.id === rule.owner || me.id === edition.submittedBy)
      edition.decision = 'withdrawn'
      action = '撤回制度申请'
    } else {
      allow(
        me.id === edition.approver && me.id !== edition.submittedBy && me.id !== edition.owner,
        '仅指定审批人可处理，不能自批',
      )
      if (x.op === 'approve') {
        allow(
          mayRead(team, s, edition.owner, doc.id) && mayRead(team, s, edition.submittedBy, doc.id),
          '提交人或负责人已失去原文权限，请重新提交',
        )
        check(edition.until > now && x.confirmed === true, '请先核对原文、适用范围和有效期')
        check(
          sentences(paragraph(store, team.id, s.id, doc.id, doc.v, edition.part))[edition.sentence - 1],
          '原文定位已变化',
        )
        edition.decision = 'approved'
        action = '批准制度版本'
      } else {
        check(x.op === 'reject')
        edition.decision = 'rejected'
        edition.reason = policyText(x.reason, 160)
        action = '驳回制度申请'
      }
    }
    edition.decided = now
  }
  policy.revision++
  s.at = Math.max(s.at + 1, now)
  store.write(team)
  store.audit(team.id, { at: now, by: me.name, action, target: s.name, detail: doc.id + ' v' + version })
  return { id: doc.id, v: version }
}
function policiesFor(team: Space, s: Service, me: Member): PolicyDocument[] {
  if (!mayRead(team, s, me.id)) return []
  const source = s.policy?.link ? original(s).service : s
  return (source.policy?.policies || []).flatMap((p) => {
    if (!mayRead(team, s, me.id, p.doc)) return []
    if (!s.homeTeam && !s.policy?.link && (me.role === 'owner' || me.id === p.owner || me.id === p.approver))
      return [p]
    const editions = p.editions
      .filter((e) => e.decision === 'approved' && e.from <= Date.now())
      .map((e) => ({
        ...e,
        owner: '',
        approver: '',
        submittedBy: '',
        reason: undefined,
        endedBy: undefined,
      }))
    return editions.length ? [{ doc: p.doc, owner: '', approver: '', editions }] : []
  })
}
function issuesFor(store: Store, team: Space, me: Member) {
  return store.db
    .prepare('SELECT body FROM policyIssues WHERE team=? ORDER BY rowid DESC')
    .all(team.id)
    .map((r) => JSON.parse(String(r.body)) as PolicyIssue)
    .filter((i) => {
      const s = team.services.find((s) => s.id === i.library)
      if (!s || !mayRead(team, s, me.id, i.doc) || (i.doc && !s.documents?.some((d) => d.id === i.doc)))
        return false
      const manager = s.policy?.policies?.find((p) => p.doc === i.doc)?.owner || i.owner
      i.owner =
        team.members.find((m) => m.id === manager && mayRead(team, s, manager, i.doc))?.id ||
        team.members.find((m) => m.role === 'owner')!.id
      return me.role === 'owner' || i.owner === me.id
    })
    .sort((a, b) => b.last - a.last)
}

function todoRows(team: Space, me: Member, issues: PolicyIssue[], memories: PolicyBoard['memories']) {
  const list: PolicyTodo[] = []
  const add = (id: string, title: string, action: string, due: number, library?: string) => {
    const [kind, key] = id.split('/')
    const section = kind === 'issue' || kind === 'memory' ? 'issues' : 'review'
    list.push({
      id: 'policy/' + id,
      owner: me.id,
      title,
      action,
      due,
      route: 'knowledge/' + (library || '') + '/' + section + '/' + key,
    })
  }
  for (const s of team.services) {
    if (s.policy?.retired || s.conflict) continue
    for (const p of s.policy?.policies || []) {
      if (!mayRead(team, s, me.id, p.doc)) continue
      const latest = s.documents?.find((d) => d.id === p.doc)
      const pending = p.editions.find((e) => !e.decision && e.v === latest?.v)
      if (pending?.approver === me.id)
        add(
          'approval/' + p.doc + '/' + pending.v,
          '制度待审核 · ' + pending.meta.name,
          '核对原文与适用范围',
          pending.from,
          s.id,
        )
      const active = effectiveEdition(p)
      if (
        p.owner === me.id &&
        latest &&
        !pending &&
        !active &&
        !p.editions.some((e) => e.v === latest.v && e.decision === 'approved' && e.from > Date.now())
      ) {
        add('renew/' + p.doc, '制度尚未生效 · ' + latest.name, '核对版本及有效期', latest.at, s.id)
      }
    }
  }
  for (const i of issues)
    if (!i.resolvedAt && i.owner === me.id)
      add(
        'issue/' + i.id,
        issueLabels[i.reason] + ' · ' + i.topic,
        '补录或处理依据',
        i.first + 86400000,
        i.library,
      )
  for (const m of memories)
    if (m.reason)
      add(
        'memory/' + m.id,
        '记忆待复核 · ' + m.name,
        '核对来源后确认或移除',
        m.reviewBy,
        m.origins[0]?.library,
      )
  return list
}
export function policyTodos(store: Store, user: string, teamId: string): PolicyTodo[] {
  const { team, me } = store.space(user, teamId)
  allow(!me.digital)
  return todoRows(team, me, issuesFor(store, team, me), memoryRows(store, team, me))
}
function affectedTasks(
  store: Store,
  team: Space,
  me: Member,
  id: string,
  memories: PolicyBoard['memories'],
): PolicyBoard['tasks'] {
  return store.db
    .prepare(
      "SELECT body FROM jobs WHERE team=? AND status IN ('scheduled','approval','queued','running','paused')",
    )
    .all(team.id)
    .flatMap((row) => {
      const j = JSON.parse(String(row.body)) as WorkItem
      const a = j.assignment
      if (!a && j.owner !== me.id) return []
      if (a) {
        const e = team.employees?.find((e) => e.id === j.owner)
        if (
          !e ||
          !visible(me, e) ||
          !current(e) ||
          a.rev <= (e.sealedThrough || 0) ||
          (a.until && a.until <= Date.now())
        )
          return []
        if (a.lane === 'personal') {
          if (a.by !== me.id || a.access !== privateScope(me)) return []
        } else {
          const c = store.db
            .prepare('SELECT body FROM staffCases WHERE team=? AND employee=? AND id=?')
            .get(team.id, e.id, a.caseId)
          if (!c || !postVisible(me, e, JSON.parse(String(c.body)))) return []
        }
        // Scheduled jobs can pin a memory before the worker has copied its origins.
        if (a.memories.length) {
          const saved = memories.filter((m) => m.staff === e.id && m.lane === a.lane)
          for (const pin of a.memories) {
            const m = saved.find((m) => m.id === pin.id && pin.rev === m.rev)
            if (!m) return []
            j.origins = mergeOrigins(j.origins, m.origins)
          }
        }
        if (a.previous) {
          const prior = store.db
            .prepare('SELECT body FROM jobs WHERE team=? AND user=? AND id=?')
            .get(team.id, e.id, a.previous)
          if (!prior) return []
          const old = JSON.parse(String(prior.body)) as WorkItem
          if (
            old.assignment?.caseId !== a.caseId ||
            old.assignment.lane !== a.lane ||
            !jobSourcesVisible(team, old, me.id)
          )
            return []
          j.origins = mergeOrigins(j.origins, jobOrigins(old))
        }
      }
      if (!jobSourcesVisible(team, j, me.id) || jobSourcesCurrent(team, j, me.id)) return []
      const origins = jobOrigins(j).filter((o) => o.library === id && !sourcesAvailable(team, [o], [me.id]))
      return origins.length ? [{ id: j.id, name: j.name, origins }] : []
    })
}

export function policyDocApi(store: Store, user: string, x: Action) {
  if (x.op === 'access') {
    const { team, me } = store.space(user, text(x.team))
    allow(!me.digital)
    const s = team.services.find((s) => s.id === x.id && isLibrary(s))
    const projected = s && !s.policy?.retired && !s.conflict && projectedLibrary(s, me)
    return {
      epoch:
        projected && (me.role === 'owner' || projected.knowledgeAccess !== 'none')
          ? libraryEpoch(projected)
          : '',
      changed: store.sync(user, team.id, x.stamp).changed,
    }
  }
  return store.atomic(() => {
    const { team, me } = store.space(user, text(x.team))
    allow(!me.digital)
    if (x.id && team.services.some((s) => s.id === x.id && isLibrary(s) && (s.policy?.retired || s.conflict)))
      allow(false, '原知识库已封存或待确认')
    if (['offer', 'accept', 'probe', 'confirmLink', 'revokeLink'].includes(x.op))
      return linkAction(store, team, me, x)
    if (x.op === 'reviewMemory' || x.op === 'discardMemory') return reviewMemory(store, team, me, x)
    if (x.op === 'board') {
      const s = x.id ? required(team.services.find((s) => s.id === x.id && isLibrary(s))) : undefined
      const issues = issuesFor(store, team, me)
      const memories = memoryRows(store, team, me)
      return {
        policies: s ? policiesFor(team, s, me) : [],
        issues: issues.filter((i) => !s || i.library === s.id),
        tasks: s ? affectedTasks(store, team, me, s.id, memories) : [],
        links: linkViews(store, team, me),
        memories,
        todos: todoRows(team, me, issues, memories),
      } satisfies PolicyBoard
    }
    if (x.op === 'resolve') {
      const i = required(issuesFor(store, team, me).find((i) => i.id === x.issue))
      check(!i.resolvedAt && x.count === i.count, '问题已变化或已处理，请刷新', 409)
      i.result = policyText(x.result, 240)
      i.resolvedAt = Date.now()
      i.resolvedBy = me.id
      store.db
        .prepare('UPDATE policyIssues SET body=? WHERE id=? AND team=?')
        .run(JSON.stringify(i), i.id, team.id)
      store.audit(team.id, {
        at: i.resolvedAt,
        by: me.name,
        action: '处理知识核验问题',
        target: i.library,
        detail: i.id,
      })
      return { id: i.id }
    }
    const s = required(team.services.find((s) => s.id === x.id && isLibrary(s)))
    if (x.op === 'verify' || x.op === 'asOf') {
      libraryScope(team, s, [user], x.op === 'verify' ? 'direct' : 'read')
      const question = text(x.question, 5000)
      const time = x.op === 'asOf' ? number(x.time, Date.now()) : Date.now()
      const hits = store.knowledge.search(team, s.id, question, [user], time).filter((h) => h.origin?.scope)
      if (x.op === 'asOf') return { time, hits }
      const response = verifyPolicyAnswer(
        store,
        team,
        [user],
        question,
        text(x.answer, 10000),
        hits.map((h) => required(h.origin)),
        [s.id],
      )
      return response || missingPolicy(store, team, s, question)
    }
    if (x.op === 'passage') {
      const version = number(x.v, Number.MAX_SAFE_INTEGER)
      const doc = text(x.doc)
      const result = store.knowledge.read(team, me, { op: 'read', id: s.id, doc, v: version })
      const meta = required(result.versions.find((m) => m.v === version))
      const part = number(x.part, meta.chunks)
      const source = s.policy?.link ? original(s) : { team, service: s }
      const quote = paragraph(store, s.homeTeam || source.team.id, source.service.id, doc, version, part)
      return { meta, lines: sentences(quote), part, quote }
    }
    if (['submit', 'approve', 'reject', 'withdraw', 'retire'].includes(x.op))
      return registerEdition(store, team, me, s, x)
    check(false, '未知的知识库操作')
  })
}
