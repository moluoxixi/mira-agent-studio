import { beginImpact } from './impact.ts'
import { randomBytes, timingSafeEqual } from 'node:crypto'
import type { Baseline } from '../shared/billing.ts'
import { entry as billingEntry } from './billing-data.ts'
import { sourcesAvailable, mergeOrigins, jobSourcesVisible } from './library-access.ts'
import { type Action, type Space, type Member } from '../shared/types.ts'
import { type WorkItem, pendingJob, jobLabel } from '../shared/web.ts'
import { pendingReceipt } from '../shared/business.ts'
import { checkPlanGrant, planGrantLost, planGrants, samePlanGrant } from './gateway-plans.ts'
import {
  finalCase,
  type Assignment,
  type CaseDetail,
  type Employee,
  type StaffAuthority,
  type StaffBoard,
  type StaffDelivery,
  type StaffHandover,
  type StaffPerformance,
  type StaffRecipient,
  type StaffPlan,
  type StaffMemory,
  staffConclusions,
  employeeLabels,
  repeatLabels,
} from '../shared/staff.ts'
import { allow, check, AppError, required, number, text, uid, fingerprint, digest, ids } from './core.ts'
import type { Runtime } from './runtime.ts'
import { claim, verifyOriginalsOnReplay } from './file-assets.ts'
import { StaffData, nextShift, day, type CaseFile, type StoredPlan } from './staff-data.ts'
import {
  capability,
  current,
  laneFor,
  manages,
  person,
  permitTool,
  postVisible,
  privateScope,
  qualified,
  recipients,
  saveProfile,
  staffOf,
  trialGrant,
  version,
} from './staff-policy.ts'

type Hooks = {
  enqueue: (user: string, action: Action, assignment: Assignment, login?: string) => WorkItem
  cancel: (item: WorkItem) => void
}
// Keep access epochs in storage only. A member who left and rejoined does not
// regain old deliveries by having the same account id.
type BoundRecipient = StaffRecipient & { access?: string }
function bindRecipients(
  team: Space,
  e: Employee,
  input: unknown,
  lane: CaseFile['lane'],
  by: Member,
  granted: BoundRecipient[] = [],
) {
  const retained = currentRecipients(team, e, granted)
  return recipients(team, e, input, lane).map((r) => {
    allow(
      by.role === 'owner' ||
        e.dispatchers.includes(r.id) ||
        retained.some((v) => v.id === r.id && v.level === r.level),
      '接收人不在本岗位的获准成员范围内，请联系管理员',
    )
    return { ...r, access: privateScope(person(team, r.id)) }
  })
}
function currentRecipients(team: Space, e: Employee, bindings: BoundRecipient[] = []) {
  return bindings
    .filter((r) => {
      const m = team.members.find((m) => m.id === r.id && !m.digital)
      return m && !manages(m, e) && r.access === privateScope(m)
    })
    .map(({ id, level }) => ({ id, level }))
}
function stalePersonal(
  c: Pick<CaseFile, 'lane' | 'delegatedUntil' | 'deadline'>,
  e: Employee,
  now = Date.now(),
) {
  return (
    c.lane === 'personal' &&
    (e.status !== 'active' || !current(e, now) || (c.delegatedUntil ?? c.deadline) <= now)
  )
}
function amount(n: number) {
  return Math.round(n * 1e8) / 1e8
}
function useMemory(x: Action) {
  check(x.useMemory === undefined || typeof x.useMemory === 'boolean', '请选择是否参考长期记忆')
  return x.useMemory !== false
}
function recall(all: StaffMemory[], message: string) {
  const keys = new Set(
    message
      .toLowerCase()
      .match(/[a-z0-9]{2,}/g)
      ?.filter(Boolean),
  )
  for (let i = 1; i < message.length; i++) {
    const word = message.slice(i - 1, i + 1)
    if (/^[\u4e00-\u9fff]{2}$/.test(word)) keys.add(word)
  }
  const rank = (m: StaffMemory) =>
    [...keys].reduce((n, t) => n + Number(m.text.toLowerCase().includes(t)), m.pinned ? 10000 : 0)
  return all
    .map((m) => ({ m, n: rank(m) }))
    .sort((a, b) => b.n - a.n)
    .slice(0, 5)
    .map(({ m }) => ({ id: m.id, rev: m.rev }))
}

export class Staff extends StaffData {
  runtime: Runtime
  private hooks: Hooks
  private nextExpiry = 0
  constructor(runtime: Runtime, hooks: Hooks) {
    super(runtime.store)
    this.runtime = runtime
    this.hooks = hooks
  }
  override log(c: CaseFile, by: string, action: string, note?: string, job?: string) {
    super.log(c, by, action, note, job)
    if (c.lane === 'personal' && c.delegatedUntil && !c.scope.startsWith('sealed:')) {
      this.db
        .prepare('UPDATE staffCases SET alarm=min(coalesce(alarm,?),?) WHERE team=? AND id=?')
        .run(c.delegatedUntil, c.delegatedUntil, c.team, c.id)
    }
  }
  override read(team: Space, me: Member, x: Action) {
    const { c, e } = super.read(team, me, x)
    if (c.lane === 'post') allow(postVisible(me, e, c), '此岗位事项未获交接授权')
    else
      allow(
        !stalePersonal(c, e) ||
          (e.status === 'paused' &&
            Math.min(c.delegatedUntil ?? c.deadline, e.until ?? Infinity) > Date.now()),
        '委托已到期或岗位已停用',
      )
    return { c, e }
  }
  // Revoking a memory also affects summaries and follow-ups derived from it.
  // Only follow links stored by the server, never an arbitrary job id.
  private available(
    team: Space,
    c: CaseFile,
    j: WorkItem,
    viewer?: string,
    use: 'current' | 'history' = 'current',
  ) {
    const seen = new Set<string>()
    let memory: StaffMemory[] | undefined
    for (;;) {
      if (seen.has(j.id) || j.withheld || !jobSourcesVisible(team, j, viewer, use)) return false
      seen.add(j.id)
      const a = j.assignment
      if (!a || a.caseId !== c.id || a.lane !== c.lane || j.owner !== c.staff) return false
      if (a.lane === 'personal' && (a.access !== c.scope || !a.until || a.until <= Date.now())) return false
      if (a.memories.length) {
        memory ??= this.memories(team.id, c.staff, c.scope, viewer)
        if (a.memories.some((m) => !memory!.some((entry) => entry.id === m.id && entry.rev === m.rev)))
          return false
      }
      if (!a.previous) return true
      j = this.job(c, a.previous)
    }
  }
  private verifyOutput(team: Space, e: Employee, me: Member, c: CaseFile, j: WorkItem) {
    const pin = capability(team, e, me, j.agent, c.lane, this.store.providers(team.id))
    permitTool(e, j.operation)
    allow(
      j.agent === c.agent &&
        pin.v === j.v &&
        j.assignment &&
        j.assignment.rev > (e.sealedThrough || 0) &&
        this.available(team, c, j, me.id),
      '交付依据不可用，请人工接管或按当前授权重新办理',
    )
  }
  protected override previous(c: CaseFile, e: Employee, agent: string, id: string) {
    const result = super.previous(c, e, agent, id)
    const team = this.store.space(e.id, c.team).team
    allow(this.available(team, c, this.job(c, id)), '此前结果引用的记忆或资料已变更，请重新提供材料')
    return result
  }
  override detail(team: Space, me: Member, x: Action): CaseDetail {
    const { c, e } = this.read(team, me, x)
    if (stalePersonal(c, e)) {
      // The original principal can record a manual resolution while suspended.
      // This shell contains no title, input, attachment, job, memory or output.
      return {
        id: c.id,
        staff: c.staff,
        lane: 'personal',
        status: c.status,
        rev: c.rev,
        title: '已封存的个人委托',
        instruction: '',
        agent: '',
        created: c.created,
        updated: c.updated,
        deadline: c.deadline,
        ended: c.ended,
        events: [],
        outputs: [],
      }
    }
    const detail = super.detail(team, me, x)
    detail.recipients = currentRecipients(team, e, c.recipients)
    let withheld = false
    detail.outputs = detail.outputs.map((output) => {
      const j = this.job(c, output.id)
      if (!output.hidden && this.available(team, c, j, me.id, 'history')) return output
      withheld = true
      return { id: j.id, title: '已封存', v: j.v, agent: j.agent, status: j.status, due: j.due, hidden: true }
    })
    if (withheld) {
      delete detail.conclusion
      detail.events = detail.events.map(({ note, ...event }) => event)
    }
    return detail
  }
  private delivery(team: Space, me: Member, c: CaseFile): StaffDelivery | undefined {
    const e = team.employees?.find((item) => item.id === c.staff)
    if (
      !e ||
      !current(e) ||
      e.status !== 'active' ||
      c.trial ||
      c.lane !== 'post' ||
      c.postGrant !== e.postGrant ||
      !c.job
    )
      return
    const recipient = currentRecipients(team, e, c.recipients).find((r) => r.id === me.id)
    if (!recipient) return
    try {
      const j = this.job(c, c.job)
      this.verifyOutput(team, e, person(team, e.manager), c, j)
      const result: StaffDelivery = {
        id: c.id,
        staff: e.id,
        name: e.name,
        code: e.code,
        level: recipient.level,
        status: c.status,
      }
      // A conclusion is a separate, human-released decision code, never a
      // model response, a free-form receipt, an evidence excerpt or a reason.
      if (
        recipient.level === 'conclusion' &&
        c.status === 'closed' &&
        c.conclusion &&
        staffConclusions.some((v) => v === c.conclusion)
      )
        result.conclusion = c.conclusion
      return result
    } catch (err) {
      if (!(err instanceof AppError)) throw err
    }
  }
  override board(team: Space, me: Member, x: Action): StaffBoard {
    const view = super.board(team, me, x)
    view.deliveries = this.db
      .prepare(
        "SELECT body FROM staffCases WHERE team=? AND lane='post' AND EXISTS (SELECT 1 FROM json_each(staffCases.body,'$.recipients') WHERE json_extract(value,'$.id')=?) ORDER BY updated DESC",
      )
      .all(team.id, me.id)
      .flatMap((row) => {
        const value = this.delivery(team, me, JSON.parse(String(row.body)))
        return value ? [value] : []
      })
    for (const entry of view.roster) {
      const e = staffOf(team, entry.id)
      // Tally only items the current supervisor may actually open.
      const count = this.db
        .prepare(
          `SELECT count(*) AS total, sum(CASE WHEN json_extract(body,'$.status') IN ('offered','review','human','failed') OR json_extract(body,'$.escalated') IS NOT NULL THEN 1 ELSE 0 END) AS attention
         FROM staffCases WHERE team=? AND employee=? AND json_extract(body,'$.status') NOT IN ('cancelled','closed')
         AND ((lane=? AND coalesce(json_extract(body,'$.delegatedUntil'),json_extract(body,'$.deadline'))>?) OR
              (lane='post' AND ? AND (? OR json_extract(body,'$.postGrant') IS ?)))`,
        )
        .get(
          team.id,
          e.id,
          current(e) && e.status === 'active' ? privateScope(me) : '',
          Date.now(),
          Number(entry.manage),
          Number(me.role === 'owner'),
          e.postGrant || null,
        )!
      entry.open = Number(count.total)
      entry.attention = Number(count.attention)
    }
    if (!view.current) return view
    const e = staffOf(team, view.current)
    if (me.role === 'owner') {
      const entry = view.roster.find((r) => r.id === e.id)
      const grants = planGrants(this.store, team, e)
      if (entry && grants.length) entry.planGrants = grants
    }
    const items = view.cases
      .filter((c) => (c.lane === 'post' ? postVisible(me, e, c) : !stalePersonal(c, e)))
      .map(({ conclusion, ...c }) => ({ ...c, recipients: currentRecipients(team, e, c.recipients) }))
    view.trials = items.filter((c) => c.trial)
    view.cases = items.filter((c) => !c.trial)
    view.plans = view.plans
      .filter((p) => postVisible(me, e, p))
      .map((p) => ({ ...p, recipients: currentRecipients(team, e, p.recipients) }))
    if (!current(e)) view.memories = []
    if (manages(me, e)) {
      view.activationReason = this.activationReason(team, e)
      if (e.status === 'trial' && view.activationReason) {
        const candidate = view.trials.find((c) => {
          if (
            c.confirmation ||
            c.takeover ||
            c.child ||
            !c.job ||
            c.jobStatus !== 'done' ||
            !['review', 'closed'].includes(c.status)
          )
            return false
          try {
            this.trialDelivery(team, me, e, this.caseFile(team.id, c.id), c.job)
            return true
          } catch (err) {
            if (!(err instanceof AppError)) throw err
            return false
          }
        })
        view.pendingTrial = candidate?.id
      }
      view.contacts = team.members
        .filter((m) => !m.digital && !manages(m, e) && (me.role === 'owner' || e.dispatchers.includes(m.id)))
        .map(({ id, name }) => ({ id, name }))
    }
    return view
  }
  private trialProof(j: WorkItem, reviewer: Member) {
    return fingerprint([
      j.team,
      j.owner,
      j.assignment?.caseId,
      j.agent,
      j.v,
      j.id,
      j.runId,
      j.answer,
      j.evidence,
      privateScope(reviewer),
    ])
  }
  private activationReason(team: Space, e: Employee): string {
    if (e.status === 'retired') return '此工号已离岗，请新建档案并试岗'
    if (e.until && e.until <= Date.now()) return '授权已到期，请编辑档案更新期限'
    if (!e.agents.length) return '请在档案分配已发布的 Agent，再交办试岗任务'
    const receipt = e.trial
    if (!qualified(e) || !receipt) return '请先交办试岗任务，由主管或管理员核对并确认本工号的交付物'
    try {
      const supervisor = person(team, e.manager)
      const providers = this.store.providers(team.id)
      for (const a of e.agents)
        capability(team, { ...e, status: 'active' }, supervisor, a.id, 'post', providers)
      if (!e.activated) {
        const c = this.caseFile(team.id, receipt.caseId)
        const j = this.job(c, receipt.job)
        const who = person(team, receipt.by)
        allow(
          c.staff === e.id &&
            c.trial &&
            c.lane === 'post' &&
            c.job === j.id &&
            c.status === 'closed' &&
            c.confirmation?.proof === receipt.proof &&
            j.status === 'done' &&
            j.assignment?.trial &&
            j.assignment.grant === receipt.grant &&
            j.assignment.rev > (e.sealedThrough || 0) &&
            this.trialProof(j, who) === receipt.proof &&
            postVisible(who, e, c) &&
            this.available(team, c, j, who.id),
          '试岗依据已失效，请重新试岗并确认',
        )
      }
      return ''
    } catch (err) {
      if (!(err instanceof AppError)) throw err
      return '岗位能力、确认人或试岗依据已变化，请编辑档案核对授权后重新试岗'
    }
  }
  private trialDelivery(team: Space, me: Member, e: Employee, c: CaseFile, expectedJob: unknown) {
    allow(
      manages(me, e) && current(e) && e.status === 'trial' && c.trial && c.lane === 'post',
      '仅主管或管理员可确认本工号的试岗任务',
    )
    check(
      !c.confirmation &&
        !c.takeover &&
        !c.child &&
        (c.status === 'review' || c.status === 'closed') &&
        c.job &&
        c.job === expectedJob,
      '请先核对本工号最近一轮试岗交付物',
      409,
    )
    const j = this.job(c, c.job)
    const pin = capability(team, e, me, c.agent, 'post', this.store.providers(team.id))
    allow(
      j.status === 'done' &&
        j.answer.trim() &&
        j.agent === c.agent &&
        j.v === pin.v &&
        j.assignment?.trial &&
        j.assignment.grant === trialGrant(e) &&
        j.assignment.rev === e.rev &&
        !j.operation &&
        this.available(team, c, j, me.id),
      '试岗交付物不可用或岗位已变更，请重新试岗',
    )
    return j
  }
  private confirmTrial(team: Space, me: Member, e: Employee, c: CaseFile, x: Action) {
    const j = this.trialDelivery(team, me, e, c, x.job)
    const note = text(x.note, 500)
    e.trial = c.confirmation = {
      staff: e.id,
      code: e.code,
      caseId: c.id,
      job: j.id,
      agent: j.agent,
      v: j.v,
      grant: trialGrant(e),
      proof: this.trialProof(j, me),
      by: me.id,
      name: me.name,
      at: Date.now(),
    }
    c.status = 'closed'
    c.ended = e.trial.at
    delete c.remindAt
    this.log(c, me.name, '已确认试岗交付物', note)
    this.store.write(team)
    this.audit(team.id, me.name, '确认数字员工试岗', e, c.id)
    return c.id
  }
  // Only the server creates assignments. Every worker entry and every runtime check
  // must still be able to reconstruct the same principal and private memory scope.
  context(j: WorkItem) {
    const a = required(j.assignment)
    const { team, me } = this.store.space(j.owner, j.team)
    const e = staffOf(team, j.owner)
    const actor = person(team, a.by)
    const c = this.caseFile(team.id, a.caseId)
    allow(
      me.digital &&
        c.staff === e.id &&
        c.lane === a.lane &&
        c.status === 'working' &&
        c.job === j.id &&
        c.agent === j.agent &&
        a.grant === trialGrant(e) &&
        !!a.trial === (e.status === 'trial') &&
        !!c.trial === !!a.trial &&
        (c.lane !== 'post' || postVisible(actor, e, c)) &&
        a.rev === e.rev &&
        a.access === privateScope(actor) &&
        c.scope === laneFor(actor, e, a.lane),
      '岗位、委托或事项已变化，请重新确认',
    )
    allow(
      a.until &&
        a.until > Date.now() &&
        a.until <= Math.min(c.delegatedUntil ?? c.deadline, e.until ?? Infinity),
      '岗位或本次委托已到期，请核对后重新交办',
    )
    if (c.plan) {
      const rule = this.plans(team.id, e.id).find((p) => p.id === c.plan)
      allow(
        rule?.active &&
          !!rule.epoch &&
          !!c.event === (rule.repeat === 'event') &&
          rule.epoch === a.eventEpoch &&
          rule.agent === j.agent &&
          postVisible(actor, e, rule) &&
          (!c.event || actor.role === 'owner') &&
          actor.id === rule.by &&
          rule.access === privateScope(actor),
        '计划或业务事件已停用、授权变化或规则已变更',
      )
      checkPlanGrant(this.store, team, e, rule.gatewayGrant)
      allow(a.until <= (rule.gatewayGrant?.expires ?? Infinity), planGrantLost)
    }
    const pin = capability(team, e, actor, j.agent, a.lane, this.store.providers(team.id))
    allow(pin.v === j.v)
    permitTool(e, j.operation)
    const delegated = a.lane === 'personal' ? actor.id : undefined
    if (delegated)
      this.runtime.resolve(delegated, {
        id: j.agent,
        team: j.team,
        rev: j.v,
        mode: 'live',
        text: j.text,
        operation: j.operation,
      })
    const memories = a.memories.length ? this.memories(team.id, e.id, c.scope) : []
    const facts = a.memories.map(
      (p) =>
        required(
          memories.find((m) => m.id === p.id && m.rev === p.rev),
          '记忆有变化，请重新确认本次任务',
        ).text,
    )
    const origins = mergeOrigins(
      ...memories.filter((m) => a.memories.some((p) => p.id === m.id)).map((m) => m.origins),
      a.previous ? this.job(c, a.previous).origins : undefined,
    )
    allow(sourcesAvailable(team, origins, delegated ? [e.id, delegated] : [e.id]), '引用的资料已撤权')
    const previous = a.previous ? this.previous(c, e, j.agent, a.previous) : undefined
    const additional = currentRecipients(team, e, c.recipients)
    allow(additional.length === (c.recipients?.length || 0), '接收人权限已变化，请重新核对交付范围')
    const authority: StaffAuthority = {
      team: team.id,
      lane: a.lane,
      employeeId: e.id,
      code: e.code,
      by: actor.id,
      caseId: c.id,
      jobId: j.id,
      agent: j.agent,
      version: j.v,
      scope: fingerprint([a.grant, a.access, c.scope, j.agent, j.v, j.operation, a.eventEpoch]),
      until: a.until,
      trial: !!a.trial,
      rule: c.plan,
      operation: j.operation && { service: j.operation.service, cap: j.operation.cap },
      recipients: delegated
        ? [{ id: delegated, level: 'detail' }]
        : [
            ...team.members
              .filter((m) => postVisible(m, e, c))
              .map((m) => ({ id: m.id, level: 'detail' as const })),
            ...additional,
          ],
    }
    return {
      authority,
      delegated,
      origins,
      caseId: c.id,
      by: a.by,
      notes: {
        name: e.name,
        department: e.department,
        title: e.title,
        duties: e.duties,
        subject: c.title,
        facts,
        previous,
      },
    }
  }
  private audit(team: string, by: string, action: string, e: Employee, id = '') {
    this.store.audit(team, {
      at: Date.now(),
      by,
      action,
      target: e.name,
      detail: [e.code, id].filter(Boolean).join(' · '),
    })
  }
  private newFile(team: Space, e: Employee, me: Member, x: Action): CaseFile {
    const now = Date.now()
    const scope = laneFor(me, e, x.lane)
    const nonce = text(x.nonce, 120)
    const deadline = number(x.deadline, now + 366 * day, now + 1000)
    const trial = e.status === 'trial'
    allow(!trial || (x.lane === 'post' && manages(me, e)), '试岗仅允许主管或管理员交办岗位任务')
    const delegatedUntil =
      x.lane === 'personal' ? number(x.delegatedUntil ?? deadline, deadline, now + 1000) : undefined
    const c: CaseFile = {
      id: uid(),
      team: team.id,
      staff: e.id,
      nonce,
      scope,
      lane: x.lane,
      trial,
      delegatedUntil,
      postGrant: x.lane === 'post' ? e.postGrant : undefined,
      baselineMinutes:
        x.lane === 'post' && !trial
          ? billingEntry<Baseline>(this.store, team.id, 'baseline', e.id)?.minutes
          : undefined,
      recipients: bindRecipients(team, e, x.recipients, x.lane, me),
      agent: '',
      title: text(x.title, 80),
      instruction: text(x.text, 5000),
      status: 'review',
      events: [],
      created: now,
      updated: now,
      deadline,
      rev: 0,
    }
    return c
  }
  private execute(
    team: Space,
    me: Member,
    e: Employee,
    c: CaseFile,
    x: Action,
    login?: string,
    eventEpoch?: string,
  ) {
    const agent = text(x.agent)
    const pin = capability(team, e, me, agent, c.lane, this.store.providers(team.id))
    const content = text(x.text, 5000)
    let until = Math.min(c.delegatedUntil ?? c.deadline, e.until ?? Infinity)
    allow(!!c.trial === (e.status === 'trial'), '岗位状态已变化，请重新交办')
    if (c.plan) {
      const rule = this.plans(team.id, e.id).find((p) => p.id === c.plan)
      allow(
        rule?.active &&
          rule.epoch &&
          rule.epoch === (eventEpoch || (c.job && this.job(c, c.job).assignment?.eventEpoch)) &&
          rule.agent === agent &&
          rule.by === me.id &&
          rule.access === privateScope(me) &&
          postVisible(me, e, rule),
        '计划或业务事件已停用、授权变化或规则已变更，请重新交办',
      )
      checkPlanGrant(this.store, team, e, rule.gatewayGrant)
      until = Math.min(until, rule.gatewayGrant?.expires ?? Infinity)
      eventEpoch = rule.epoch
    }
    allow(
      until > Date.now() && (!x.due || x.due < until),
      '开始执行时间必须早于岗位授权、委托和事项的截止时间',
    )
    permitTool(e, x.operation)
    if (c.lane === 'personal')
      this.runtime.resolve(me.id, {
        id: agent,
        team: team.id,
        rev: pin.v,
        mode: 'live',
        text: content,
        operation: x.operation,
      })
    if (x.previous) {
      check(x.op === 'run' && c.job === x.previous, '仅可引用当前事项刚完成的上一轮结果')
      this.previous(c, e, agent, x.previous)
    }
    const remember = useMemory(x)
    const assignment: Assignment = {
      caseId: c.id,
      grant: trialGrant(e),
      trial: !!c.trial,
      until,
      eventEpoch,
      lane: c.lane,
      by: me.id,
      access: privateScope(me),
      rev: e.rev,
      previous: x.previous || undefined,
      useMemory: remember,
      memories: remember
        ? recall(
            this.memories(team.id, e.id, c.scope).filter(
              (m) =>
                !m.origins ||
                sourcesAvailable(team, m.origins, c.lane === 'personal' ? [e.id, me.id] : [e.id]),
            ),
            c.title + ' ' + content,
          )
        : [],
    }
    const j = this.hooks.enqueue(
      e.id,
      {
        op: 'send',
        team: team.id,
        agent,
        v: pin.v,
        text: content,
        files: x.files,
        operation: x.operation,
        confirmed: x.confirmed,
        due: x.due,
        approval: x.approval === true,
        reason: x.reason || e.name + ' · ' + (c.lane === 'post' ? '岗位工作' : '个人委托'),
      },
      assignment,
      c.lane === 'personal' ? login : undefined,
    )
    j.files.forEach((file, index) =>
      claim(this.store, x.files[index].upload, team.id, me.id, login, 'attachment', j.id, '', index, file),
    )
    if (c.job && c.jobStatus === 'done') {
      c.reworks = (c.reworks || 0) + 1
      c.reviewed = { by: me.id, at: Date.now(), passed: false }
    }
    c.status = 'working'
    delete c.conclusion
    c.job = j.id
    c.agent = agent
    c.jobStatus = j.status
    delete c.takenBy
    delete c.remindAt
    this.log(c, me.name, jobLabel[j.status] + ' · ' + j.name, c.events.length ? content : undefined, j.id)
    this.audit(team.id, me.name, '交办数字员工任务', e, c.id)
  }
  private dispatch(
    team: Space,
    me: Member,
    e: Employee,
    x: Action,
    login?: string,
    plan?: string,
    event?: CaseFile['event'],
    epoch?: string,
  ) {
    const scope = laneFor(me, e, x.lane)
    const found = this.db
      .prepare('SELECT id FROM staffCases WHERE team=? AND employee=? AND lane=? AND nonce=?')
      .get(team.id, e.id, scope, text(x.nonce, 120))
    const hash = fingerprint([
      me.id,
      x.title,
      x.text,
      x.agent,
      x.operation,
      Array.isArray(x.files) ? x.files.map((f) => ({ name: f.name, text: f.text })) : x.files,
      x.deadline,
      x.delegatedUntil,
      x.recipients,
      x.due,
      x.approval,
      x.confirmed,
      x.reason,
      useMemory(x),
    ])
    if (found) {
      const old = this.caseFile(team.id, String(found.id))
      allow(
        old.lane === 'post' ? postVisible(me, e, old) : !stalePersonal(old, e),
        '旧派单已封存，请按当前权限新建事项',
      )
      check(old.requestHash === hash, '此请求已受理，不能更改后重复提交', 409)
      verifyOriginalsOnReplay(
        this.store,
        team.id,
        me.id,
        login,
        old.events.find((ev) => ev.job)?.job,
        x.files,
      )
      return old.id
    }
    const c = this.newFile(team, e, me, x)
    c.plan = plan
    c.event = event
    c.requestHash = hash
    this.execute(team, me, e, c, x, login, epoch)
    return c.id
  }
  private stop(c: CaseFile) {
    if (c.job && c.status === 'working') {
      const j = this.job(c, c.job)
      if (pendingJob(j.status) || j.status === 'paused') {
        this.hooks.cancel(j)
        c.jobStatus = 'cancelled'
      }
    }
    delete c.remindAt
  }
  private suspend(team: Space, e: Employee, by: string, note: string, all: boolean) {
    for (const p of this.plans(team.id, e.id)) {
      if (!p.active) continue
      p.active = false
      delete p.eventKey
      delete p.epoch
      p.error = note
      p.rev++
      this.savePlan(team.id, e.id, p)
    }
    for (const c of this.open(team.id, e.id)) {
      if (c.scope.startsWith('sealed:')) continue
      // A change of grant ends the original consent to send a receipt. An
      // already accepted request remains independent under its own supervisor.
      if (c.child) this.withdraw(c, by)
      if (c.parent && c.status !== 'offered') {
        this.receipt(c, by, '协办岗位授权已变化，结束等待，不再回传结果')
        delete c.parent
        this.log(c, by, '转为独立事项，不再回传结果')
      }
      if (!all && c.status !== 'working' && c.status !== 'offered') continue
      this.stop(c)
      if (c.status === 'offered') {
        c.status = 'cancelled'
        c.ended = Date.now()
        this.receipt(c, by, '对方岗位或授权已变化，未接单')
        delete c.parent
      } else {
        c.status = 'human'
        c.takeover = true
        c.takenBy = c.lane === 'post' ? e.manager : undefined
      }
      this.log(c, by, note, c.lane === 'post' ? '已转人工，请核对已执行的操作。' : '请本人核对已执行的操作。')
    }
  }
  // Revoke the lookup keys rather than deleting history needed to reconcile a
  // prior external action. Restoring the role must never restore these keys.
  private sealPersonal(team: Space, e: Employee, scope?: string) {
    const selector = scope ? 'lane=?' : "lane!='post' AND lane NOT LIKE 'sealed:%'"
    const args = scope ? [team.id, e.id, scope] : [team.id, e.id]
    const prefix = 'sealed:' + uid() + ':'
    this.db
      .prepare(
        `UPDATE staffCases SET lane=?||lane,alarm=NULL,body=json_set(body,'$.scope',?||lane)
      WHERE team=? AND employee=? AND ${selector}`,
      )
      .run(prefix, prefix, ...args)
    this.db
      .prepare(
        `UPDATE staffMemories SET lane=?||lane
      WHERE team=? AND employee=? AND ${selector}`,
      )
      .run(prefix, ...args)
  }
  private status(team: Space, me: Member, e: Employee, x: Action) {
    allow(me.role === 'owner')
    version(e.rev, x)
    check(
      e.status !== 'retired' &&
        ['active', 'trial', 'paused', 'retired'].includes(x.status) &&
        e.status !== x.status,
      '岗位状态已变化',
    )
    if (x.status === 'active') {
      const reason = this.activationReason(team, e)
      allow(!reason, reason)
    }
    const finish = beginImpact(this.store, me.id, team, x)
    if (x.status === 'active') {
      if (e.status === 'paused') this.sealPersonal(team, e)
      e.status = 'active'
      e.activated = true
      for (const a of e.agents) capability(team, e, me, a.id, 'post', this.store.providers(team.id))
    } else {
      if (x.status === 'trial') {
        check(!e.until || e.until > Date.now(), '请先更新授权期限')
        e.activated = false
      }
      if (!e.activated) delete e.trial
      e.status = x.status
    }
    if (e.status !== 'active') e.sealedThrough = e.rev
    const msg = '数字员工' + employeeLabels[e.status]
    e.rev++
    required(team.members.find((m) => m.id === e.id && m.digital)).access = uid()
    this.suspend(team, e, me.name, msg, e.status !== 'active')
    if (e.status === 'retired' || e.status === 'trial') this.sealPersonal(team, e)
    this.store.write(team)
    this.audit(team.id, me.name, msg, e)
    finish()
    this.nextExpiry = 0
  }
  private stopPlanWork(team: Space, e: Employee, p: StoredPlan, by: Member, reason: string) {
    for (const c of this.open(team.id, e.id)) {
      if (c.plan !== p.id || c.status !== 'working') continue
      this.stop(c)
      c.status = 'human'
      c.takenBy = by.id
      c.takeover = true
      this.log(c, by.name, reason)
    }
  }
  private plan(team: Space, me: Member, e: Employee, x: Action) {
    allow(manages(me, e))
    allow(!x.lane || x.lane === 'post', '计划仅可用于岗位工作')
    const plans = this.plans(team.id, e.id)
    const prev = x.id ? required(plans.find((p) => p.id === x.id)) : undefined
    if (prev) {
      allow(postVisible(me, e, prev), '此计划未获交接授权')
      version(prev.rev, x)
    }
    const event = x.repeat === 'event'
    if (prev?.repeat === 'event' || event) allow(me.role === 'owner', '业务事件只能由管理员配置')
    const stopPrevious = () => {
      if (!prev?.active) return
      this.stopPlanWork(team, e, prev, me, '规则已变更，停止执行，请人工核对')
    }
    if (x.op === 'removePlan') {
      const p = required(prev)
      stopPrevious()
      this.db.prepare('DELETE FROM staffPlans WHERE id=?').run(p.id)
      this.audit(team.id, me.name, '删除工作计划', e, p.id)
      return p.id
    }
    if (x.op === 'pausePlan') {
      const p = required(prev)
      stopPrevious()
      p.active = false
      delete p.eventKey
      delete p.epoch
      p.rev++
      this.savePlan(team.id, e.id, p)
      this.audit(team.id, me.name, '暂停工作计划', e, p.id)
      return p.id
    }
    allow(e.status === 'active' && current(e), '上岗后才能启用周期计划')
    check(plans.length < 24 || prev, '单个员工最多保留 24 个计划')
    check(typeof x.repeat === 'string' && Object.hasOwn(repeatLabels, x.repeat))
    const time = event ? '00:00' : text(x.time, 5)
    check(/^([01]\d|2[0-3]):[0-5]\d$/.test(time), '请指定有效的北京时间')
    const agent = text(x.agent)
    capability(team, e, me, agent, 'post', this.store.providers(team.id))
    let gatewayGrant: StaffPlan['gatewayGrant']
    let evidence = ''
    if (prev?.gatewayGrant || x.gatewayGrant !== undefined) {
      allow(me.role === 'owner', '仅管理员可确认关联应用的授权')
      const selected = planGrants(this.store, team, e).find((g) => g.approval === x.gatewayGrant)
      allow(selected && (!prev?.gatewayGrant || selected.source === prev.gatewayGrant.source), planGrantLost)
      const { approval, source, expires } = selected
      gatewayGrant = { approval, source, expires }
      evidence = ' · ' + selected.reference
    }
    const p: StoredPlan = {
      id: prev?.id || uid(),
      by: me.id,
      access: privateScope(me),
      postGrant: e.postGrant,
      gatewayGrant,
      epoch: uid(),
      recipients: bindRecipients(team, e, x.recipients, 'post', me),
      title: text(x.title, 80),
      instruction: text(x.text, event ? 4600 : 5000),
      source: event ? text(x.source, 60) : undefined,
      agent,
      repeat: x.repeat as StaffPlan['repeat'],
      useMemory: useMemory(x),
      time,
      day: number(x.day ?? 1, 6, 0),
      hours: number(x.hours, 24 * 31),
      next: 0,
      active: true,
      last: prev?.last,
      rev: (prev?.rev || 0) + 1,
    }
    stopPrevious()
    if (!event) p.next = nextShift(p, Date.now())
    else {
      const token = randomBytes(32).toString('base64url')
      p.eventKey = digest(token)
      this.savePlan(team.id, e.id, p)
      this.audit(team.id, me.name, prev ? '更新业务事件并轮换凭据' : '授权业务事件', e, p.id + evidence)
      return { id: p.id, token, path: '/api/events/' + [team.id, e.id, p.id].join('/') }
    }
    this.savePlan(team.id, e.id, p)
    this.audit(team.id, me.name, prev ? '更新工作计划' : '创建工作计划', e, p.id + evidence)
    return p.id
  }

  // One unguessable credential per rule. The sender provides a reference, never
  // a prompt, target, operation, role or callback URL. A receipt conveys no result data.
  event(teamId: string, employeeId: string, ruleId: string, auth: string, input: Record<string, unknown>) {
    const match = /^Bearer ([\w-]{43})$/.exec(auth)
    allow(match, '事件凭据无效')
    return this.store.atomic(() => {
      const p = this.plans(teamId, employeeId).find((p) => p.id === ruleId)
      allow(
        p?.eventKey &&
          p.epoch &&
          p.repeat === 'event' &&
          p.active &&
          timingSafeEqual(Buffer.from(p.eventKey), Buffer.from(digest(match[1]))),
        '事件凭据无效或已停用',
      )
      const { team, me } = this.store.space(p.by, teamId)
      const e = staffOf(team, employeeId)
      allow(
        me.role === 'owner' &&
          p.access === privateScope(me) &&
          e.status === 'active' &&
          current(e) &&
          p.postGrant === e.postGrant,
        '请重新确认事件规则和岗位授权',
      )
      checkPlanGrant(this.store, team, e, p.gatewayGrant)
      const identifier = (value: unknown) => {
        const result = text(value, 96)
        check(
          /^[A-Za-z0-9][A-Za-z0-9._-]*$/.test(result),
          '事件编号和业务单号仅支持字母、数字、点、横线和下划线',
        )
        return result
      }
      check(Object.keys(input).length === 2, '仅接受事件编号和业务单号')
      const id = identifier(input.eventId),
        reference = identifier(input.reference)
      const nonce = 'event-' + fingerprint([p.id, id])
      const found = this.db
        .prepare("SELECT id FROM staffCases WHERE team=? AND employee=? AND lane='post' AND nonce=?")
        .get(teamId, e.id, nonce)
      if (found) {
        const prev = this.caseFile(team.id, String(found.id))
        check(prev.plan === p.id && prev.event?.reference === reference, '该事件编号已用于其他单号', 409)
        return { receipt: prev.id, duplicate: true }
      }
      const event = { id, reference, source: required(p.source) }
      const last = this.dispatch(
        team,
        me,
        e,
        {
          op: 'create',
          lane: 'post',
          title: p.title,
          text: p.instruction + '\n业务单号 ' + reference,
          agent: p.agent,
          recipients: this.planRecipients(team, e, p),
          useMemory: p.useMemory,
          nonce,
          deadline: Date.now() + p.hours * 3600000,
        },
        undefined,
        p.id,
        event,
        p.epoch,
      )
      this.savePlan(team.id, e.id, { ...p, last })
      this.audit(team.id, event.source, '收到业务事件', e, last)
      return { receipt: last, duplicate: false }
    })
  }
  private planRecipients(team: Space, e: Employee, p: StoredPlan) {
    const current = currentRecipients(team, e, p.recipients)
    allow(p.epoch && current.length === (p.recipients?.length || 0), '计划授权或接收人已变化，请重新核对计划')
    return current
  }

  // A handoff carries only the text deliberately shared by the originating supervisor.
  // The other employee never reads the original job, memory, files or responses.
  private offer(team: Space, me: Member, e: Employee, c: CaseFile, x: Action) {
    allow(!c.trial && c.lane === 'post' && e.status === 'active' && current(e) && manages(me, e))
    check(
      !c.from && !c.parent && !c.child && c.status !== 'working' && !finalCase(c.status),
      '请先处理当前协办或等待执行完成',
    )
    const dest = staffOf(team, text(x.target))
    allow(dest.id !== e.id && dest.status === 'active' && current(dest), '请选择另一位在岗员工')
    const child = this.newFile(team, dest, person(team, dest.manager), {
      op: 'offer',
      lane: 'post',
      title: x.title,
      text: x.text,
      deadline: x.deadline,
      nonce: uid(),
    })
    child.parent = c.id
    child.from = e.name
    child.status = 'offered'
    this.log(child, me.name, '收到 ' + e.name + ' 的协办邀请')
    delete c.takenBy
    c.child = child.id
    c.status = 'waiting'
    delete c.remindAt
    this.log(c, me.name, '已邀请 ' + dest.name + ' 协办', child.title)
  }
  private withdraw(c: CaseFile, by: string) {
    const child = this.caseFile(c.team, required(c.child))
    check(child.parent === c.id && !finalCase(child.status), '协办状态已更新，请刷新后再试')
    delete c.child
    if (c.status === 'waiting') c.status = 'review'
    if (child.status === 'offered') {
      child.status = 'cancelled'
      child.ended = Date.now()
      this.log(child, by, '发起方已撤回邀请')
      this.log(c, by, '已撤回协办')
    } else {
      // After acceptance the other supervisor controls their own work.
      delete child.parent
      delete c.accepted
      this.log(child, by, '发起方已结束等待，转为独立事项，不再回传结果')
      this.log(c, by, '已结束等待，不再接收回执，对方保留独立事项')
    }
  }
  private receipt(c: CaseFile, by: string, note: string) {
    if (!c.parent) return
    const parent = this.caseFile(c.team, c.parent)
    if (parent.child !== c.id) return
    delete parent.accepted
    delete parent.child
    if (parent.status === 'waiting') parent.status = 'review'
    this.log(parent, by, '收到协办回执', note)
  }
  private actCase(team: Space, me: Member, x: Action, login?: string) {
    const { e, c } = this.read(team, me, x)
    allow(x.lane === undefined || x.lane === c.lane, '个人委托与岗位工作不可转换，请按原范围办理')
    version(c.rev, x)
    if (stalePersonal(c, e))
      allow(['take', 'close', 'cancel'].includes(x.op), '委托已封存，仅原委托人可核对收尾')
    if (x.op === 'confirmTrial') return this.confirmTrial(team, me, e, c, x)
    if (x.op === 'deliver') {
      allow(
        c.lane === 'post' &&
          !c.trial &&
          c.postGrant === e.postGrant &&
          current(e) &&
          e.status === 'active' &&
          manages(me, e),
        '仅在岗的岗位工作可以调整交付范围',
      )
      check(!['working', 'cancelled', 'offered'].includes(c.status), '请等待当前执行完成后再调整交付范围')
      const recipients = bindRecipients(team, e, x.recipients, 'post', me, c.recipients)
      if (recipients.length) {
        this.verifyOutput(team, e, me, c, this.job(c, required(c.job)))
      }
      if (x.conclusion) {
        check(
          c.status === 'closed' &&
            recipients.some((r) => r.level === 'conclusion') &&
            staffConclusions.some((v) => v === x.conclusion),
          '请在结案后选择可交付的核对结论',
        )
      }
      c.recipients = recipients
      c.conclusion = x.conclusion || undefined
      this.log(
        c,
        me.name,
        '已核对交付范围',
        recipients.length ? '已指定接收人，按进度或结论分别交付' : '已撤回所有额外交付',
      )
      this.audit(team.id, me.name, '核对岗位事项接收人', e, c.id)
      return c.id
    }
    check(!c.confirmation, '已确认的试岗记录不可变更，请另行交办')
    if (x.op === 'reopen') {
      check(finalCase(c.status) && !c.parent, '只能重开已结束的独立事项')
      check(current(e), '请先恢复岗位')
      check(!!c.trial === (e.status === 'trial'), '试岗与正式事项不能互相转换')
      if (c.reviewed) {
        c.reviewed = { by: me.id, at: Date.now(), passed: false }
        c.reworks = (c.reworks || 0) + 1
      }
      delete c.conclusion
      if (c.escalated || (c.ended && c.ended > c.deadline)) c.overdue = true
      c.status = 'review'
      c.deadline = number(x.deadline, Date.now() + 366 * day, Date.now() + 1000)
      delete c.ended
      delete c.escalated
      delete c.takenBy
      this.log(c, me.name, '重新开启', text(x.note, 500))
    } else {
      check(!finalCase(c.status), '事项已经结束')
      if (x.op === 'offer') this.offer(team, me, e, c, x)
      else if (c.status === 'offered') {
        if (x.op === 'accept') {
          const source = this.caseFile(team.id, required(c.parent))
          const origin = staffOf(team, source.staff)
          allow(
            source.child === c.id &&
              source.status === 'waiting' &&
              origin.status === 'active' &&
              current(origin),
            '发起方已停用或撤回协办',
          )
          this.execute(team, me, e, c, { op: 'run', agent: x.agent, text: c.instruction }, login)
          source.accepted = true
          this.log(source, me.name, e.name + ' 已接单')
        } else {
          check(x.op === 'decline', '请先接受或退回协办邀请')
          const note = text(x.note, 500)
          c.status = 'cancelled'
          c.ended = Date.now()
          this.log(c, me.name, '退回协办', note)
          this.receipt(c, e.name, '已退回 · ' + note)
        }
      } else if (x.op === 'take') {
        check(!c.child, '请先撤回协办或结束等待')
        this.stop(c)
        c.status = 'human'
        c.takenBy = me.id
        c.takeover = true
        this.log(c, me.name, '已人工接管', text(x.note || '自动执行已停止，外部操作需人工核对。', 500))
      } else if (x.op === 'run') {
        check(!c.child && c.status !== 'working', '请等待本轮执行或协办结束')
        if (c.job)
          check(
            !pendingReceipt(this.job(c, c.job).progress?.steps),
            '上一轮仍有待确认的外部操作，请核对回执或取消状态后再办理',
          )
        this.execute(team, me, e, c, x, login)
      } else if (x.op === 'wait') {
        check(!c.child && c.status !== 'working', '请先结束当前执行或协办')
        c.remindAt = number(x.remindAt, Date.now() + 366 * day, Date.now() + 1000)
        c.status = 'waiting'
        delete c.takenBy
        this.log(c, me.name, '设置跟进提醒', text(x.note, 500))
      } else if (x.op === 'note') {
        this.log(c, me.name, '补充记录', text(x.note, 1000))
      } else if (x.op === 'close' || x.op === 'cancel') {
        const close = x.op === 'close'
        check(!c.child, '请等待协办回执或先撤回协办')
        check(!close || ['human', 'review'].includes(c.status), '请先核对结果或人工接管，再提交结案依据')
        const note = text(x.note, 1000)
        const receipt = c.parent ? text(x.receipt, 500) : ''
        if (close) {
          const j = c.job && this.job(c, c.job)
          const passed = !!j && j.status === 'done' && c.status === 'review'
          if (passed) this.verifyOutput(team, e, me, c, j)
          c.reviewed = { by: me.id, at: Date.now(), passed }
        }
        this.stop(c)
        c.status = close ? 'closed' : 'cancelled'
        c.ended = Date.now()
        if (c.ended > c.deadline) c.overdue = true
        this.log(c, me.name, close ? '核对结案' : '已取消', note)
        this.receipt(c, e.name, receipt)
        if (receipt) this.log(c, me.name, '已向发起岗位回执', receipt)
      } else if (x.op === 'withdraw') {
        this.withdraw(c, me.name)
      } else check(false, '未知的事项操作')
    }
    this.audit(team.id, me.name, c.events.at(-1)!.action, e, c.id)
    return c.id
  }
  private performance(team: Space, me: Member, e: Employee, x: Action): StaffPerformance {
    const lane = x.lane
    const scope = laneFor(me, e, lane)
    const days = number(x.days ?? 0, 366, 0)
    const now = Date.now()
    const offset = 8 * 3600000
    const since = days ? (Math.floor((now + offset) / day) - days + 1) * day - offset : 0
    // Use settled/estimated invoice amounts including external charges. Fall
    // back to legacy runs only where no charge row already accounts for them.
    const rows = this.db
      .prepare(
        `
      WITH charges AS (
        SELECT json_extract(body,'$.staffCase') AS caseId, json_extract(body,'$.amount') AS amount,
               (json_extract(body,'$.estimated') AND json_extract(body,'$.receipt') IS NULL) AS estimated,
               json_extract(body,'$.pending') AS pending
          FROM billingCalls WHERE team=? AND json_extract(body,'$.employee')=?
          AND json_extract(body,'$.status') NOT IN ('void','reserved')
        UNION ALL
        SELECT json_extract(body,'$.staffCase'),json_extract(body,'$.cost'),json_extract(body,'$.estimated'),0
          FROM runs r WHERE team=? AND json_extract(body,'$.user')=? AND json_extract(body,'$.staffCase') IS NOT NULL
          AND NOT EXISTS (SELECT 1 FROM billingCalls b WHERE b.team=r.team AND b.run=r.id)
      ), expenses AS (
        SELECT caseId,sum(coalesce(amount,0)) AS cost,max(estimated) AS estimated,
               max(amount IS NULL OR coalesce(pending,0)) AS unpriced FROM charges GROUP BY caseId
      )
      SELECT c.body, expenses.cost, expenses.estimated, expenses.unpriced FROM staffCases c
      LEFT JOIN expenses ON expenses.caseId=c.id
      WHERE c.team=? AND c.employee=? AND c.lane=? AND json_extract(c.body,'$.created')>=?
        AND coalesce(json_extract(c.body,'$.trial'),0)=0 ORDER BY c.updated DESC
    `,
      )
      .all(team.id, e.id, team.id, e.id, team.id, e.id, scope, since)
    const items: StaffPerformance['items'] = []
    for (const row of rows) {
      const c = JSON.parse(String(row.body)) as CaseFile
      if (lane === 'post' ? !postVisible(me, e, c) : stalePersonal(c, e, now)) continue
      const { id, title, created, ended, status, deadline } = c
      const takeover = !!c.takeover || c.events.some((v) => v.action === '已人工接管')
      const reviewed = !!c.reviewed && status !== 'cancelled'
      const passed = reviewed && status === 'closed' && !!c.reviewed?.passed
      const firstPassed = passed && !takeover && !c.reworks && c.events.filter((v) => v.job).length === 1
      const overdue = status !== 'cancelled' && (!!c.overdue || !!c.escalated || (ended ?? now) > deadline)
      items.push({
        id,
        title,
        status,
        created,
        ended,
        deadline,
        overdue,
        firstPassed,
        reviewed,
        passed,
        takeover,
        cost: amount(Number(row.cost || 0)),
        estimated: !!row.estimated,
        unpriced: !!row.unpriced,
      })
    }
    const total = items.length
    const completed = items.filter((i) => i.status === 'closed').length
    const cancelled = items.filter((i) => i.status === 'cancelled').length
    const reviewed = items.filter((i) => i.reviewed).length
    const firstPassed = items.filter((i) => i.firstPassed).length
    const passed = items.filter((i) => i.passed).length
    const takeovers = items.filter((i) => i.takeover).length
    const cost = amount(items.reduce((sum, i) => sum + i.cost, 0))
    const unpriced = items.some((i) => i.unpriced)
    const rate = (n: number, base: number) => (base ? Math.round((n * 10000) / base) / 100 : undefined)
    const stats: StaffPerformance = {
      lane,
      total,
      completed,
      cancelled,
      reviewed,
      firstPassed,
      passed,
      takeovers,
      overdue: items.filter((i) => i.overdue).length,
      firstPassRate: rate(firstPassed, reviewed),
      passRate: rate(passed, reviewed),
      takeoverRate: rate(takeovers, total),
      cost,
      unpriced,
      unitCost: total && !unpriced ? amount(cost / total) : undefined,
      estimated: items.some((i) => i.estimated),
      items,
    }
    const baseline = lane === 'post' && billingEntry<Baseline>(this.store, team.id, 'baseline', e.id)
    if (baseline) {
      stats.baselineMinutes = baseline.minutes
      stats.savedMinutes =
        Math.round((baseline.minutes * passed - baseline.reviewMinutes * reviewed) * 10) / 10
    }
    if (x.export === true)
      this.audit(team.id, me.name, lane === 'post' ? '导出岗位工作报告' : '导出本人的委托报告', e)
    return stats
  }
  private preview(team: Space, me: Member, e: Employee, target: string): StaffHandover {
    allow(me.role === 'owner' && !me.digital && e.status !== 'retired', '仅管理员可交接尚未离岗的岗位')
    const to = person(team, target)
    const cases = this.open(team.id, e.id).filter(
      (c) => c.lane === 'post' && !c.trial && c.status !== 'offered',
    )
    // Results from an earlier grant are sealed during handover. Only
    // independent notes can be accepted by the incoming supervisor.
    const memories = this.memories(team.id, e.id, 'post', me.id).filter(
      (m) => !m.sourceJob && (!m.origins || sourcesAvailable(team, m.origins, [me.id, e.id, to.id])),
    )
    const plans = this.plans(team.id, e.id)
    const revisions = (items: { id: string; rev: number }[]) => items.map(({ id, rev }) => [id, rev]).sort()
    return {
      stamp: fingerprint([
        team.id,
        e.id,
        e.rev,
        privateScope(to),
        revisions(cases),
        revisions(memories),
        revisions(plans),
      ]),
      cases: cases.map(({ id, title, status }) => ({ id, title, status })),
      memories: memories.map(({ id, text }) => ({ id, text })),
      plans: plans.map(({ id, title }) => ({ id, title })),
    }
  }
  private transfer(team: Space, me: Member, e: Employee, prior: Employee, input?: Action) {
    const from = prior.manager
    const next = person(team, e.manager)
    const preview = this.preview(team, me, prior, e.manager)
    if (input) check(input.stamp === preview.stamp, '交接范围已变化，请刷新并重新核对', 409)
    const selected = (key: 'cases' | 'memories' | 'plans') => {
      const values = new Set(ids(input?.[key] ?? [], preview[key].length))
      allow(
        [...values].every((id) => preview[key].some((item) => item.id === id)),
        '交接范围包含未授权的记录',
      )
      return values
    }
    const cases = selected('cases'),
      memories = selected('memories'),
      plans = selected('plans')
    e.postGrant = uid()
    e.handover = { by: me.id, at: Date.now(), from, to: next.id, count: cases.size }
    this.suspend(team, e, me.name, '主管变更，已暂停自动办理，待核对', false)
    for (const c of this.open(team.id, e.id)) {
      if (c.lane !== 'post') continue
      const hadRecipients = !!c.recipients?.length
      c.recipients = []
      delete c.conclusion
      if (cases.has(c.id)) {
        c.postGrant = e.postGrant
        if (c.status === 'human') c.takenBy = e.manager
        this.log(c, me.name, '岗位工作已移交给新主管', next.name)
      } else if (c.takenBy || hadRecipients) {
        if (c.takenBy) c.takenBy = me.id
        this.log(c, me.name, '保留给管理员核对，未交接')
      }
    }
    for (const p of this.plans(team.id, e.id)) {
      if (!plans.has(p.id)) continue
      p.postGrant = e.postGrant
      p.recipients = []
      delete p.last
      delete p.eventKey
      delete p.epoch
      p.rev++
      this.savePlan(team.id, e.id, p)
    }
    const seal = this.db.prepare(
      "UPDATE staffMemories SET lane=? WHERE team=? AND employee=? AND lane='post' AND id=?",
    )
    for (const m of this.db
      .prepare("SELECT id FROM staffMemories WHERE team=? AND employee=? AND lane='post'")
      .all(team.id, e.id)) {
      if (!memories.has(String(m.id))) seal.run('sealed:' + e.postGrant, team.id, e.id, m.id)
    }
    this.audit(
      team.id,
      me.name,
      '交接岗位工作',
      e,
      cases.size + ' 件 · ' + plans.size + ' 项计划 · ' + memories.size + ' 条岗位记忆',
    )
  }
  private changeProfile(team: Space, me: Member, x: Action) {
    allow(me.role === 'owner')
    const prior = x.id ? { ...staffOf(team, text(x.id)) } : undefined
    let e: Employee
    if (x.op === 'handover') {
      const old = required(prior)
      version(old.rev, x)
      e = staffOf(team, old.id)
      e.manager = person(team, text(x.manager)).id
      check(e.manager !== old.manager, '请指定另一位主管')
      e.dispatchers = e.dispatchers.filter((id) => id !== e.manager)
      e.sealedThrough = e.rev++
      if (!e.activated) delete e.trial
      required(team.members.find((m) => m.id === e.id && m.digital)).access = uid()
    } else {
      const saved = saveProfile(team, me, x, this.store.providers(team.id))
      e = staffOf(team, saved.id)
    }
    if (prior) {
      if (prior.manager !== e.manager) this.transfer(team, me, e, prior, x.op === 'handover' ? x : x.handover)
      else this.suspend(team, e, me.name, '岗位配置已更改，请核对后重新发起', false)
      if (prior.activated && !e.activated) this.sealPersonal(team, e)
      else
        for (const id of new Set([...prior.dispatchers, prior.manager])) {
          const member = team.members.find((m) => m.id === id && !m.digital)
          if (member && !manages(member, e) && !e.dispatchers.includes(id))
            this.sealPersonal(team, e, privateScope(member))
        }
    }
    this.store.write(team)
    this.audit(team.id, me.name, prior ? '更新数字员工档案' : '创建数字员工', e)
    this.nextExpiry = 0
    return { id: e.id }
  }
  handle(user: string, x: Action, login?: string) {
    const { team, me } = this.store.space(user, x.team)
    allow(!me.digital)
    if (['create', 'run', 'accept', 'plan'].includes(x.op))
      allow(
        ['authority', 'delegated', 'assignment', 'employee', 'by'].every((field) => !Object.hasOwn(x, field)),
        '执行身份和岗位授权只能由服务端核验',
      )
    if (x.op === 'board') return this.board(team, me, x)
    if (x.op === 'detail') return this.detail(team, me, x)
    if (x.op === 'delivery') {
      const delivery = this.delivery(team, me, this.caseFile(team.id, text(x.id)))
      allow(delivery && (!x.staff || x.staff === delivery.staff), '没有本事项的接收权限')
      return delivery
    }
    if (x.op === 'handoverPreview')
      return this.preview(team, me, staffOf(team, text(x.staff)), text(x.manager))
    if (x.op === 'performance') return this.performance(team, me, staffOf(team, text(x.staff)), x)
    return this.store.atomic(() => {
      if (x.op === 'profile' || x.op === 'handover') {
        const finish = beginImpact(this.store, user, team, x)
        const result = this.changeProfile(team, me, x)
        finish()
        return result
      }
      const e = staffOf(team, text(x.staff))
      if (x.staffRev !== undefined) check(e.rev === x.staffRev, '岗位已变动，请刷新后重新核对授权', 409)
      if (x.op === 'status') {
        this.status(team, me, e, x)
        return { id: e.id }
      }
      if (x.op === 'remember' || x.op === 'forget') {
        if (x.lane === 'personal') allow(e.status === 'active' && current(e), '请先上岗再管理个人记忆')
        if (x.fromCase || x.fromJob) {
          const result = this.detail(team, me, { op: 'detail', staff: e.id, id: text(x.fromCase) })
          allow(
            result.lane === x.lane &&
              !stalePersonal(result, e) &&
              (!x.fromJob ||
                result.outputs.some((o) => o.id === x.fromJob && o.status === 'done' && !o.hidden)),
            '不能跨工号、跨范围或使用已封存结果记录经验',
          )
        }
        const id = this.memory(team, me, e, x)
        if (x.id) this.store.revision++
        this.audit(team.id, me.name, x.op === 'forget' ? '删除员工记忆' : '更新员工记忆', e, id)
        return { id }
      }
      if (['plan', 'pausePlan', 'removePlan'].includes(x.op)) {
        const result = this.plan(team, me, e, x)
        return typeof result === 'string' ? { id: result } : result
      }
      if (x.op === 'create') return { id: this.dispatch(team, me, e, x, login) }
      return { id: this.actCase(team, me, x, login) }
    })
  }
  // Events have no due date. Check the partial index of linked plans independently
  // of their next occurrence, including immediately after a restart.
  private checkLinkedPlans(now: number) {
    let changed = false
    let team: Space | undefined, employee: Employee | undefined
    let grants: ReturnType<typeof planGrants> = []
    const linked = this.db.prepare(`SELECT team,employee,body FROM staffPlans
      WHERE json_extract(body,'$.gatewayGrant') IS NOT NULL AND json_extract(body,'$.active')=1
      ORDER BY team,employee`)
    for (const row of linked.all()) {
      if (!team || team.id !== row.team) {
        team = this.store.space(String(row.employee), String(row.team)).team
        employee = undefined
      }
      if (!employee || employee.id !== row.employee) {
        employee = staffOf(team, String(row.employee))
        grants = planGrants(this.store, team, employee, now)
      }
      const p = JSON.parse(String(row.body)) as StoredPlan
      if (p.gatewayGrant && samePlanGrant(grants, p.gatewayGrant)) continue
      const owner = required(team.members.find((m) => m.role === 'owner'))
      const t = team,
        e = employee
      this.store.atomic(() => {
        this.stopPlanWork(t, e, p, { ...owner, name: '系统' }, planGrantLost)
        this.savePlan(t.id, e.id, {
          ...p,
          active: false,
          eventKey: undefined,
          epoch: undefined,
          error: planGrantLost,
          rev: p.rev + 1,
        })
        this.audit(t.id, '系统', '暂停工作计划', e, p.id + ' · 关联应用授权失效')
      })
      changed = true
    }
    return changed
  }
  // The existing job pump owns these alarms. A suspended case holds no sandbox or model.
  tick(now = Date.now()) {
    let dirty = this.checkLinkedPlans(now)
    if (now >= this.nextExpiry) {
      this.nextExpiry = now + 30000
      const rows = this.db
        .prepare(
          "SELECT id FROM spaces WHERE EXISTS (SELECT 1 FROM json_each(spaces.body,'$.employees') WHERE json_extract(value,'$.until')<=? AND json_extract(value,'$.status') IN ('active','trial'))",
        )
        .all(now)
      for (const row of rows) {
        this.store.atomic(() => {
          const team = JSON.parse(
            String(this.db.prepare('SELECT body FROM spaces WHERE id=?').get(String(row.id))!.body),
          ) as Space
          const owner = required(team.members.find((m) => m.role === 'owner'))
          for (const e of team.employees || []) {
            if (!e.until || e.until > now || !['active', 'trial'].includes(e.status)) continue
            this.status(team, { ...owner, name: '授权到期' }, e, {
              op: 'status',
              status: 'paused',
              rev: e.rev,
            })
            dirty = true
          }
        })
      }
    }
    for (const row of this.db
      .prepare('SELECT team,id FROM staffCases WHERE alarm<=? ORDER BY alarm LIMIT 100')
      .all(now)) {
      this.store.atomic(() => {
        const c = this.caseFile(String(row.team), String(row.id))
        if (c.lane === 'personal' && (c.delegatedUntil ?? c.deadline) <= now) {
          if (!finalCase(c.status)) {
            this.stop(c)
            c.status = 'human'
            c.takeover = true
            this.log(c, '系统', '委托到期，已停止自动执行并封存')
          }
          const sealed = 'sealed:' + uid()
          this.db
            .prepare(
              "UPDATE staffCases SET lane=?,alarm=NULL,body=json_set(body,'$.scope',?) WHERE team=? AND id=?",
            )
            .run(sealed, sealed, c.team, c.id)
          this.store.touch(c.team)
          dirty = true
          return
        }
        if (c.remindAt && c.remindAt <= now) {
          delete c.remindAt
          if (c.status === 'waiting') c.status = 'review'
          this.log(c, '系统', '提醒时间已到，请继续跟进')
        }
        if (!c.escalated && c.deadline <= now && !c.takenBy && !finalCase(c.status)) {
          c.escalated = now
          this.log(c, '系统', c.lane === 'post' ? '已超时，列入主管待处理' : '已超时，提醒委托人')
        }
        dirty = true
      })
    }
    for (const row of this.db
      .prepare('SELECT team,employee,body FROM staffPlans WHERE due<=? ORDER BY due LIMIT 30')
      .all(now)) {
      const p = JSON.parse(String(row.body)) as StoredPlan
      const t = String(row.team),
        id = String(row.employee)
      try {
        this.store.atomic(() => {
          const { team } = this.store.space(id, t)
          const e = staffOf(team, id),
            me = person(team, p.by)
          allow(manages(me, e) && p.access === privateScope(me), '计划创建人或权限已变化，请主管重新核对')
          allow(p.postGrant === e.postGrant && p.epoch, '岗位交接或计划授权已变更，请重新核对')
          allow(e.status === 'active' && current(e, now))
          const last = this.dispatch(
            team,
            me,
            e,
            {
              op: 'create',
              lane: 'post',
              title: p.title,
              text: p.instruction,
              agent: p.agent,
              recipients: this.planRecipients(team, e, p),
              useMemory: p.useMemory,
              nonce: 'shift-' + p.id + '-' + p.next,
              deadline: now + p.hours * 3600000,
            },
            undefined,
            p.id,
            undefined,
            p.epoch,
          )
          // Coalesce missed intervals after downtime. Do not flood the team with old jobs.
          this.savePlan(t, id, { ...p, last, next: nextShift(p, now), rev: p.rev + 1 })
        })
      } catch (err) {
        if (!(err instanceof AppError)) throw err
        this.savePlan(t, id, {
          ...p,
          active: false,
          eventKey: undefined,
          epoch: undefined,
          error: err.message,
          rev: p.rev + 1,
        })
      }
      dirty = true
    }
    return dirty
  }
}
