import { exportCheck } from './export-policy.ts'
import { assetFor } from './file-assets.ts'
import { publicProgress } from './program.ts'
import { jobOrigins, jobSourcesCurrent, jobSourcesVisible, sourcesAvailable } from './library-access.ts'
import {
  confirmWording,
  recallableMemories,
  reviewDate,
  reviewReason,
  storedMemories,
} from './policy-doc-memory.ts'
import { policyText } from './policy-doc-source.ts'
import type { ReviewMemory } from '../shared/policy-doc.ts'
import type { Store } from './store.ts'
import { liveOf, type Space, type Member, type Action, type Model } from '../shared/types.ts'
import {
  finalCase,
  type StaffCase,
  type Employee,
  type StaffMemory,
  type StaffPlan,
  type EmployeeView,
  type StaffBoard,
  type CaseDetail,
  type CaseOutput,
  type Lane,
} from '../shared/staff.ts'
import { pendingJob, type WorkItem } from '../shared/web.ts'
import { allow, check, required, text, uid } from './core.ts'
import {
  badge,
  manages,
  visible,
  privateScope,
  laneFor,
  capability,
  version,
  staffOf,
  current,
  permitTool,
} from './staff-policy.ts'

const parse = <T>(row: Record<string, unknown>) => JSON.parse(String(row.body)) as T
export const day = 86400000
// Department schedules use China standard time, independent of the server's own time zone.
export function nextShift(plan: Pick<StaffPlan, 'time' | 'day' | 'repeat'>, now: number) {
  const offset = 8 * 3600000
  const [h, m] = plan.time.split(':').map(Number)
  let next = Math.floor((now + offset) / day) * day - offset + h * 3600000 + m * 60000
  if (next <= now) next += day
  for (let i = 0; i < 7; i++, next += day) {
    const weekday = new Date(next + offset).getUTCDay()
    if (
      plan.repeat === 'daily' ||
      (plan.repeat === 'weekdays' ? weekday >= 1 && weekday <= 5 : weekday === plan.day)
    )
      return next
  }
  throw Error('班次配置无效')
}

export type StoredPlan = StaffPlan & { access: string; eventKey?: string; epoch?: string }
export type CaseFile = StaffCase & { team: string; scope: string; nonce: string; requestHash?: string }
export class StaffData {
  store: Store
  constructor(store: Store) {
    this.store = store
  }
  get db() {
    return this.store.db
  }
  caseFile(team: string, id: string) {
    return parse<CaseFile>(
      required(
        this.db.prepare('SELECT body FROM staffCases WHERE team=? AND id=?').get(team, text(id)),
        '工作事项不存在',
      ),
    )
  }
  read(team: Space, me: Member, x: Action) {
    const e = staffOf(team, text(x.staff))
    const c = this.caseFile(team.id, x.id)
    allow(e.id === c.staff && c.scope === laneFor(me, e, c.lane), '无法查看此事项')
    return { e, c }
  }
  log(c: CaseFile, by: string, action: string, note?: string, job?: string) {
    c.rev++
    c.updated = Math.max(Date.now(), c.updated + 1)
    c.events.push({ at: c.updated, by, action, note, job })
    let alarm: number | null = finalCase(c.status) || !!c.escalated || c.takenBy ? null : c.deadline
    if (!finalCase(c.status) && c.remindAt) alarm = Math.min(alarm ?? Infinity, c.remindAt)
    this.db
      .prepare(
        'INSERT INTO staffCases VALUES(?,?,?,?,?,?,?,?) ON CONFLICT(id) DO UPDATE SET alarm=excluded.alarm,updated=excluded.updated,body=excluded.body',
      )
      .run(c.id, c.team, c.staff, c.scope, c.nonce, alarm, c.updated, JSON.stringify(c))
    this.store.touch(c.team)
  }
  open(team: string, id: string) {
    return this.db
      .prepare(
        "SELECT body FROM staffCases WHERE team=? AND employee=? AND json_extract(body,'$.status') NOT IN ('closed','cancelled')",
      )
      .all(team, id)
      .map(parse<CaseFile>)
  }
  job(c: CaseFile, id: string) {
    const j = parse<WorkItem>(
      required(
        this.db.prepare('SELECT body FROM jobs WHERE team=? AND user=? AND id=?').get(c.team, c.staff, id),
      ),
    )
    allow(j.assignment?.caseId === c.id && j.assignment.lane === c.lane)
    return j
  }
  protected previous(c: CaseFile, e: Employee, agent: string, id: string) {
    const j = this.job(c, id)
    // Resolve only a completed, readable output from this case and grant epoch.
    allow(
      j.agent === agent &&
        j.status === 'done' &&
        j.assignment &&
        j.assignment.rev > (e.sealedThrough || 0) &&
        j.v === e.agents.find((a) => a.id === agent)?.v,
      '此前的结果已封存或执行 Agent 不一致，请重新提交所需材料',
    )
    permitTool(e, j.operation)
    allow(jobSourcesCurrent(this.store.space(e.id, c.team).team, j), '引用的资料已撤权、过期或换版')
    return j.answer.slice(0, 1500)
  }
  changed(j: WorkItem) {
    if (!j.assignment) return
    const c = this.caseFile(j.team, j.assignment.caseId)
    if (c.status !== 'working' || c.job !== j.id || c.jobStatus === j.status) return
    c.jobStatus = j.status
    if (pendingJob(j.status) || (j.status === 'paused' && j.pauseReason)) {
      this.log(
        c,
        j.by,
        j.status === 'running'
          ? '开始执行'
          : j.status === 'scheduled'
            ? '已安排执行'
            : j.status === 'approval'
              ? '等待审批'
              : j.status === 'paused'
                ? '暂停，等待处理'
                : '已进入队列',
      )
    } else {
      c.status = j.status === 'done' ? 'review' : 'failed'
      this.log(c, j.by, j.status === 'done' ? '已提交结果，等待人工核对' : '执行中止，需人工处理')
    }
  }
  private isolation(j: WorkItem, operator: boolean): CaseOutput['isolation'] {
    if (!j.runId) return
    const row = this.db
      .prepare(
        "SELECT json_extract(body,'$.isolation') AS body FROM runs WHERE team=? AND id=? AND json_extract(body,'$.user')=? AND json_extract(body,'$.staffCase')=?",
      )
      .get(j.team, j.runId, j.owner, j.assignment!.caseId)
    if (!row?.body) return
    const { provider, state, policyChecked, harnessCompleted, engine, rounds, environment } =
      parse<NonNullable<CaseOutput['isolation']>>(row)
    return {
      ...(operator ? { provider } : {}),
      state,
      policyChecked,
      harnessCompleted,
      engine,
      rounds,
      environment,
    }
  }
  detail(team: Space, me: Member, x: Action): CaseDetail {
    const { c, e } = this.read(team, me, x)
    const { team: _, scope, nonce, requestHash, ...detail } = c
    const outputs: CaseOutput[] = []
    const denied = exportCheck(this.store, team, me.id)
    const operator = this.store.registry.operator(me.id)
    // Reuse the caller's current memory scope. Never copy old memory text into a job or a case log.
    let memories: Map<string, StaffMemory> | undefined
    const providers = this.store.providers(team.id)
    for (const event of c.events) {
      if (!event.job) continue
      const j = this.job(c, event.job)
      const base = { id: j.id, title: j.name, v: j.v, agent: j.agent, status: j.status, due: j.due }
      try {
        const pin = capability(team, e, me, j.agent, c.lane, providers)
        allow(pin.v === j.v && j.assignment && j.assignment.rev > (e.sealedThrough || 0))
        permitTool(e, j.operation)
        allow(jobSourcesVisible(team, j, me.id), '引用的资料已撤权')
        if (j.assignment.memories.length)
          memories ??= new Map(this.memories(team.id, e.id, c.scope, me.id).map((m) => [m.id, m]))
        // Only the uploader gets controls for saved originals. Other authorized
        // participants keep the same list of filenames as before.
        const originalSlots =
          j.assignment.by === me.id && this.store.control?.info().objects
            ? j.files.flatMap((_, i) =>
                assetFor(this.db, team.id, me.id, 'attachment', j.id, '', i) ? [i] : [],
              )
            : []
        outputs.push({
          ...base,
          ...publicProgress(j.progress, j.status === 'done', true),
          artifactDenied: denied(j, 'artifact') || undefined,
          pauseReason: j.pauseReason,
          assignedReviewer: j.assignedReviewer,
          deadline: j.deadline,
          canRetry:
            c.job === j.id &&
            c.status === 'failed' &&
            j.assignment.by === me.id &&
            !c.child &&
            ['error', 'paused'].includes(j.status),
          runId: j.runId,
          isolation: this.isolation(j, operator),
          operation: j.operation,
          operationName: j.operationName,
          continued: !!j.assignment.previous,
          useMemory: j.assignment.useMemory !== false,
          memoryReferences: j.assignment.memories.map(({ id, rev }) => {
            const m = memories?.get(id)
            return m?.rev === rev && (!m.origins || sourcesAvailable(team, m.origins, [me.id, e.id]))
              ? m.text
              : null
          }),
          answer: j.status === 'done' ? j.answer : undefined,
          error: j.error,
          files: j.files.map((f) => f.name),
          ...(originalSlots.length
            ? { originalSlots, attachmentDenied: denied(j, 'attachment') || undefined }
            : {}),
          evidence: j.status === 'done' ? j.evidence : undefined,
        })
      } catch {
        outputs.push({ ...base, hidden: true })
      }
    }
    return { ...detail, outputs }
  }
  memories(t: string, employee: string, scope: string, viewer?: string) {
    return recallableMemories(this.store, t, employee, scope, viewer)
  }
  memory(team: Space, me: Member, e: Employee, x: Action) {
    const lane: Lane = x.lane
    const scope = laneFor(me, e, lane)
    const all = storedMemories(this.store, team.id, e.id, scope)
    const prev = x.id
      ? required(
          all.find((m) => m.id === x.id),
          '记忆不存在',
        )
      : undefined
    if (prev) version(prev.rev, x)
    if (x.op === 'forget') {
      const id = required(prev).id
      this.db
        .prepare('DELETE FROM staffMemories WHERE team=? AND employee=? AND lane=? AND id=?')
        .run(team.id, e.id, scope, id)
      return id
    }
    allow(current(e), '请先恢复数字员工的在岗状态')
    allow(lane !== 'personal' || e.status === 'active', '个人记忆仅可在岗时维护')
    if (prev)
      allow(
        this.memories(team.id, e.id, scope, me.id).some((m) => m.id === prev.id),
        '记忆已失效，请先在知识库复核',
      )
    check(all.length < 100 || prev, '每个范围最多保存 100 条记忆，请先清理')
    let origins = prev?.origins
    if (x.fromJob) {
      const c = this.caseFile(team.id, text(x.fromCase))
      allow(c.scope === scope && c.staff === e.id && c.lane === lane)
      this.read(team, me, { op: 'detail', staff: e.id, id: c.id })
      allow(!prev || prev.sourceJob === x.fromJob, '不能更换已有记忆的来源事项')
      const j = this.job(c, text(x.fromJob))
      allow(
        j.status === 'done' &&
          !j.withheld &&
          jobSourcesCurrent(team, j, me.id) &&
          (lane === 'post' || (j.assignment?.access === scope && (j.assignment.until || 0) > Date.now())) &&
          j.assignment!.rev > (e.sealedThrough || 0),
      )
      const output = this.detail(team, me, { op: 'detail', id: c.id, staff: e.id }).outputs.find(
        (o) => o.id === j.id,
      )
      allow(output && !output.hidden, '来源事项已封存')
      origins = jobOrigins(j)
    }
    if (origins) allow(sourcesAvailable(team, origins, [me.id, e.id]))
    const m: ReviewMemory = {
      origins,
      staffRev: e.rev,
      sourceJob: x.fromJob || prev?.sourceJob,
      sourceCase: x.fromJob ? x.fromCase : prev?.sourceCase,
      reviewBy: reviewDate(x.reviewBy),
      confirmedBy: me.id,
      confirmedAt: Date.now(),
      previousOrigins: prev?.previousOrigins,
      id: prev?.id || uid(),
      lane,
      text: policyText(x.text, 500),
      pinned: x.pinned === true,
      updated: Date.now(),
      by: me.name,
      rev: (prev?.rev || 0) + 1,
    }
    check(
      !reviewReason(this.store, team, m, [me.id, e.id]),
      '请从引用有效且无冲突制度的已完成事项保存金额规则',
    )
    confirmWording(this.store, team, m.origins || [], m.text)
    check(!all.some((a) => a.id !== m.id && a.text === m.text), '该记忆已存在')
    check(!m.pinned || all.filter((a) => a.pinned && a.id !== m.id).length < 3, '最多置顶三条记忆')
    this.db
      .prepare('INSERT INTO staffMemories VALUES(?,?,?,?,?) ON CONFLICT(id) DO UPDATE SET body=excluded.body')
      .run(m.id, team.id, e.id, scope, JSON.stringify(m))
    return m.id
  }
  plans(t: string, employee: string) {
    return this.db
      .prepare('SELECT body FROM staffPlans WHERE team=? AND employee=? ORDER BY rowid DESC')
      .all(t, employee)
      .map(parse<StoredPlan>)
  }
  savePlan(team: string, staff: string, p: StoredPlan) {
    this.db
      .prepare(
        'INSERT INTO staffPlans VALUES(?,?,?,?,?) ON CONFLICT(id) DO UPDATE SET due=excluded.due,body=excluded.body',
      )
      .run(p.id, team, staff, p.active && p.repeat !== 'event' ? p.next : null, JSON.stringify(p))
    this.store.touch(team)
  }
  private summary(team: Space, me: Member, e: Employee, providers: Model[]): EmployeeView {
    const manage = manages(me, e)
    const abilities = e.agents.flatMap((pin) => {
      const a = team.agents.find((a) => a.id === pin.id)
      const live = a && liveOf(a)
      let ready = true,
        personal = true
      try {
        capability(team, e, me, pin.id, manage ? 'post' : 'personal', providers)
      } catch {
        ready = false
      }
      try {
        capability(team, e, me, pin.id, 'personal', providers)
      } catch {
        personal = false
      }
      if (!manage && !personal) return []
      // A supervisor can manage a post without having personal access to the underlying Agent.
      // Project only the tool form for this grant, never service contents or prompt text.
      const tools = ready
        ? e.tools.flatMap((t) => {
            if (!live?.config.services.some((b) => b.id === t.service && b.caps.includes(t.cap))) return []
            const service = team.services.find(
              (s) => s.id === t.service && s.enabled && s.allowed.includes(t.cap),
            )
            const cap = service?.capabilities.find((c) => c.kind === 'tool' && c.id === t.cap)
            if (!service || !cap) return []
            return [
              {
                service: {
                  id: service.id,
                  name: service.name,
                  approval: service.approval || service.type === 'http',
                },
                cap,
                limit: manage && t.field ? t.field + ' 仅限 ' + t.values?.join('、') : undefined,
              },
            ]
          })
        : []
      return [{ ...{ id: pin.id, v: pin.v }, name: live?.config.name || '已下架', ready, personal, tools }]
    })
    const keys = [privateScope(me), manage ? 'post' : '']
    const counts = this.db
      .prepare(
        "SELECT count(*) as total, sum(CASE WHEN json_extract(body,'$.status') IN ('offered','review','failed','human') OR json_extract(body,'$.escalated') IS NOT NULL THEN 1 ELSE 0 END) AS attention FROM staffCases WHERE team=? AND employee=? AND lane IN (?,?) AND json_extract(body,'$.status') NOT IN ('closed','cancelled')",
      )
      .get(team.id, e.id, ...keys)!
    return {
      ...badge(e),
      managerName: team.members.find((m) => m.id === e.manager)?.name || '已离开团队',
      manage,
      profile: manage ? e : undefined,
      duties: e.duties,
      until: e.until,
      abilities,
      open: Number(counts.total),
      attention: Number(counts.attention),
    }
  }
  board(team: Space, me: Member, x: Action): StaffBoard {
    const all = team.employees || []
    const providers = this.store.providers(team.id)
    const roster = all.filter((e) => visible(me, e)).map((e) => this.summary(team, me, e, providers))
    const currentId = x.staff
      ? text(x.staff)
      : roster.find((e) => e.status !== 'retired')?.id || roster[0]?.id
    const result: StaffBoard = {
      roster,
      colleagues: [],
      current: currentId,
      cases: [],
      memories: [],
      plans: [],
    }
    if (!currentId) return result
    const e = staffOf(team, currentId)
    allow(visible(me, e))
    const scopes = [privateScope(me)]
    if (manages(me, e)) {
      scopes.push('post')
      result.plans = this.plans(team.id, e.id).map(({ access, eventKey, epoch, ...plan }) => plan)
      result.colleagues = all.filter((x) => x.id !== e.id && x.status === 'active' && current(x)).map(badge)
    }
    result.memories = scopes
      .flatMap((key) => this.memories(team.id, e.id, key, me.id))
      .filter((m) => !m.origins || sourcesAvailable(team, m.origins, [me.id, e.id]))
      .map(({ id, lane, text, pinned, rev, by, updated, origins }) => ({
        id,
        lane,
        text,
        pinned,
        rev,
        by,
        updated,
        origins,
      }))
    result.cases = this.db
      .prepare(
        "SELECT json_remove(body,'$.team','$.scope','$.events','$.nonce','$.requestHash','$.instruction') AS body FROM staffCases WHERE team=? AND employee=? AND lane IN (?,?) ORDER BY updated DESC",
      )
      .all(team.id, e.id, scopes[0], scopes[1] ?? '')
      .map(parse<StaffBoard['cases'][number]>)
    return result
  }
}
