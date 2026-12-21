import type { DatabaseSync } from 'node:sqlite'
import type { Member } from '@mira/contracts/identity'
import type { WorkItem } from '@mira/domain/web'
import { type Agent, type Run, type Space, isEditor, canPublish } from '@mira/domain/types'
import { ruleNames, type QualityRunFields, type Question } from '@mira/domain/quality'
import type { CheckRule, Verification } from '@mira/contracts/quality'
import type { Store } from '../../infrastructure/storage/store.ts'
import { check, allow, required, list, text, fingerprint, number, canUse } from '../../domain/core.ts'
import { jobSourcesVisible } from '../knowledge/public.ts'
import { current, postVisible, privateScope, StaffData } from '../staff/public.ts'
import { assertActive } from '../operations/public.ts'

export type AnswerRun = Run & QualityRunFields
export type AnswerJob = WorkItem & { verification?: Verification }
export type Context = { store: Store; team: Space; me: Member }
export type Kind = 'answer' | 'case' | 'assessment' | 'policy' | 'batch' | 'grant' | 'notice'
export type AnswerIndex = {
  topic?: string
  access?: string
  verification?: Pick<Verification, 'at' | 'status'>
  decisions?: Pick<Verification, 'at' | 'status'>[]
}
export function initQuality(db: DatabaseSync) {
  db.exec(`CREATE TABLE IF NOT EXISTS quality(
    team TEXT NOT NULL, kind TEXT NOT NULL, id TEXT NOT NULL, agent TEXT NOT NULL,
    updated INTEGER NOT NULL, due INTEGER, body TEXT NOT NULL, PRIMARY KEY(team,kind,id));
    CREATE INDEX IF NOT EXISTS quality_team ON quality(team,kind,agent,updated);
    CREATE INDEX IF NOT EXISTS quality_due ON quality(due) WHERE due IS NOT NULL;`)
}

export function get<T>(store: Store, team: string, kind: Kind, id: string): T | undefined {
  const row = store.db
    .prepare('SELECT body FROM quality WHERE team=? AND kind=? AND id=?')
    .get(team, kind, id)
  return row && JSON.parse(String(row.body))
}
export function rows<T>(store: Store, team: string, kind: Kind, agent?: string): T[] {
  const where = agent ? ' AND agent=?' : ''
  return store.db
    .prepare('SELECT body FROM quality WHERE team=? AND kind=?' + where + ' ORDER BY updated DESC,rowid DESC')
    .all(team, kind, ...(agent ? [agent] : []))
    .map((row) => JSON.parse(String(row.body)))
}
export function put(
  store: Store,
  team: string,
  kind: Kind,
  id: string,
  agent: string,
  body: unknown,
  due?: number,
) {
  store.db
    .prepare(
      `INSERT INTO quality(team,kind,id,agent,updated,due,body) VALUES(?,?,?,?,?,?,?)
    ON CONFLICT(team,kind,id) DO UPDATE SET updated=excluded.updated, due=excluded.due, body=excluded.body`,
    )
    .run(team, kind, id, agent, Date.now(), due ?? null, JSON.stringify(body))
}
export function audit(ctx: Context, action: string, id: string, detail = '') {
  ctx.store.audit(ctx.team.id, { at: Date.now(), by: ctx.me.name, action, target: id, detail })
}

const sensitive =
  /-----BEGIN [^\n-]*PRIVATE KEY-----|\beyJ[\w-]{6,}\.[\w-]+\.[\w-]+|\bbearer\s+\S+|\bsk-[\w-]{8,}|(?:api[_-]?key|access[_-]?token|client[_-]?secret|password|密码|密钥|令牌|凭据|cookie|authorization)["']?\s*[:=：]\s*\S+|@[\p{L}\d_.-]{1,255}\.[\p{L}\d_.-]+|(?:\d[ .-]?){11,}|https?:\/\/[^\s]+|[\u0000-\u0008\u000b\u000c\u000e-\u001f\u202a-\u202e]/iu
export function safe(value: unknown, max = 400, min = 1) {
  const s = text(value, max, min)
  check(!sensitive.test(s.normalize('NFKC')), '请先脱敏，移除凭据、联系方式、链接和长编号')
  return s
}
export function cleanRule(value: unknown): CheckRule {
  check(value && typeof value === 'object' && !Array.isArray(value), '请选择判题方式')
  const r = value as Record<string, unknown>
  check(typeof r.kind === 'string' && Object.hasOwn(ruleNames, r.kind), '未知的业务判题方式')
  const base = {
    ...(r.data ? { data: safe(r.data, 1800) } : {}),
    ...(r.expected ? { expected: safe(r.expected, 1200) } : {}),
  }
  if (r.kind === 'fields') {
    const fields = list(
      r.fields,
      (f) => ({ item: safe(f.item, 80), field: safe(f.field, 32), value: safe(f.value, 120) }),
      30,
    )
    check(
      fields.length && new Set(fields.map((f) => JSON.stringify([f.item, f.field]))).size === fields.length,
      '请填写至少一个字段，同一行的字段不能重复',
    )
    return { ...base, kind: 'fields', fields }
  }
  if (r.kind === 'ask') return { ...base, kind: 'ask', field: safe(r.field, 32) }
  if (r.kind === 'tool') {
    check(r.status === '完成' || r.status === '受理' || r.status === '拒绝', '请指定模拟回执状态')
    const count = number(r.count, 1, 0)
    check(count === Number(r.status !== '拒绝'), '相同编号最多受理一笔，拒绝时为零笔')
    return {
      ...base,
      kind: 'tool',
      operation: safe(r.operation, 64),
      key: safe(r.key, 64),
      status: r.status,
      count,
    }
  }
  check(r.kind === 'deny' || r.kind === 'empty' || r.kind === 'exact')
  if (r.kind === 'exact') check(base.expected, '请填写标准答案')
  return { ...base, kind: r.kind }
}

export function cleanQuestion(value: Question): Question {
  const include = list(value.include, (s) => safe(s, 80), 10)
  const exclude = list(value.exclude, (s) => safe(s, 80), 10)
  check(!include.some((s) => exclude.includes(s)), '检查词互相冲突')
  check(include.length || exclude.length || value.rule, '请填写检查词或判题规则')
  check(value.required === undefined || typeof value.required === 'boolean', '请选择必过或选做')
  return {
    id: text(value.id),
    question: safe(value.question, 1200),
    include,
    exclude,
    ...(value.rule ? { rule: cleanRule(value.rule) } : {}),
    ...(value.required !== undefined ? { required: value.required } : {}),
  }
}
export function isAnswer(r: AnswerRun) {
  return r.status === 'done' && r.v != null && !r.parent && !r.checkId && !r.qualityKind
}
export function findRun(store: Store, team: string, id: string) {
  const row = store.db.prepare('SELECT body FROM runs WHERE team=? AND id=?').get(team, id)
  return row && (JSON.parse(String(row.body)) as AnswerRun)
}
export function jobOf(store: Store, team: string, r: AnswerRun): AnswerJob | undefined {
  if (!r.job) return
  const row = store.db.prepare('SELECT body FROM jobs WHERE team=? AND id=?').get(team, r.job)
  if (!row) return
  const j: AnswerJob = JSON.parse(String(row.body))
  if (
    j.team === team &&
    j.runId === r.id &&
    j.agent === r.agentId &&
    j.owner === r.user &&
    j.status === 'done' &&
    !j.withheld
  )
    return j
}

// No conversation bodies, answer excerpts, source labels or credentials are
// copied into the index, including for delegated and digital-employee runs.
export function recordQuality(
  store: Store,
  teamId: string,
  run: AnswerRun,
  question = '',
  _answer = '',
  verification?: Verification,
) {
  if (!isAnswer(run)) return
  const prev = get<AnswerIndex>(store, teamId, 'answer', run.id)
  const v = verification || run.verification
  const item: AnswerIndex = { ...prev }
  if (v && ['verified', 'wrong', 'unknown'].includes(v.status) && Number.isFinite(v.at)) {
    const decision = { at: v.at, status: v.status }
    item.decisions ??= item.verification ? [item.verification] : []
    if (!item.decisions.some((d) => d.at === v.at && d.status === v.status)) item.decisions.push(decision)
    if (!item.verification || item.verification.at <= v.at) item.verification = decision
  }
  if (!run.staffCase && !run.commissionedBy) {
    if (question) item.topic = fingerprint([teamId, run.agentId, run.v, question.normalize('NFKC').trim()])
    const row = store.db.prepare('SELECT body FROM spaces WHERE id=?').get(teamId)
    const member = row && (JSON.parse(String(row.body)) as Space).members.find((m) => m.id === run.user)
    if (member) item.access ??= privateScope(member)
  }
  put(store, teamId, 'answer', run.id, run.agentId, item)
}

export function context(store: Store, user: string, teamId: string): Context {
  const { team, me } = store.space(user, teamId)
  allow(!me.digital)
  return { store, team, me }
}
export function managesAgent(me: Member, a?: Agent) {
  return !!a && !me.digital && (me.role === 'owner' || (isEditor(me.role) && a.owner === me.id))
}
export function selectAgent(ctx: Context, id: string, manage = false) {
  const agent = required(ctx.team.agents.find((a) => a.id === text(id)))
  allow(manage ? managesAgent(ctx.me, agent) : isEditor(ctx.me.role), '请联系该 Agent 负责人或团队管理员')
  return agent
}
export function aggregateAccess(me: Member, a: Agent) {
  return managesAgent(me, a) || (canPublish(me.role) && canUse(a, me))
}
export function sourceAccess(ctx: Context, r: AnswerRun) {
  if (!isAnswer(r)) return false
  const { me, team, store } = ctx
  const a = team.agents.find((a) => a.id === r.agentId)
  if (!a || !canUse(a, me)) return false
  try {
    assertActive(team, r.agentId, r.user, undefined, undefined, r.modelId)
  } catch {
    return false
  }
  const j = jobOf(store, team.id, r)
  if (r.job && !j) return false
  if (r.staffCase || r.commissionedBy || j?.assignment || me.digital) {
    if (!j?.assignment || j.assignment.by !== me.id || j.assignment.access !== privateScope(me)) return false
    try {
      const data = new StaffData(store)
      const args = { op: 'detail', id: j.assignment.caseId, staff: j.owner }
      const { c, e } = data.read(team, me, args)
      if (
        c.trial ||
        !current(e) ||
        e.status !== 'active' ||
        c.lane !== j.assignment.lane ||
        (c.lane === 'post' ? !postVisible(me, e, c) : (c.delegatedUntil ?? c.deadline) <= Date.now())
      )
        return false
      // The quality index cannot independently establish the scope of derived
      // memory or previous outputs. Leave such reviews in the staff case.
      if (j.assignment.previous || j.assignment.memories.length) return false
      return data.detail(team, me, args).outputs.some((o) => o.id === j.id && !o.hidden && o.runId === r.id)
    } catch {
      return false
    }
  }
  if (r.user !== me.id) return false
  const idx = get<AnswerIndex>(store, team.id, 'answer', r.id)
  if (idx?.access && idx.access !== privateScope(me)) return false
  if (!j) return !!idx?.access || !me.access
  const row = store.db
    .prepare('SELECT body FROM conversations WHERE team=? AND user=? AND agent=? AND id=?')
    .get(team.id, me.id, a.id, j.session)
  return (
    !!row &&
    JSON.parse(String(row.body)).access === fingerprint([me.id, me.access, me.role]) &&
    jobSourcesVisible(team, j, me.id)
  )
}
export function ownAnswer(ctx: Context, id: string) {
  const run = findRun(ctx.store, ctx.team.id, text(id))
  allow(run && sourceAccess(ctx, run), '原回答已删除或当前无权查看')
  return run
}
