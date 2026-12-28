import { privateScope } from '../../domain/core.ts'
import { staffQueries } from './repository.generated.ts'
import { jobSourcesVisible } from '../library-access/public.ts'
import type { Action, Space } from '@mira/domain/types'
import type { Member } from '@mira/contracts/identity'
import { type WorkItem } from '@mira/domain/web'
import { planGrants } from '../gateway/public.ts'
import {
  type CaseDetail,
  type Employee,
  type StaffBoard,
  type StaffDelivery,
  staffConclusions,
} from '@mira/domain/staff'
import type { StaffMemory } from '@mira/contracts/staff'
import { allow, check, AppError, text, fingerprint } from '@mira/runner/guards'
import type { ChatRequest } from '@mira/contracts/sessions'
import type { CaseFile } from '../../domain/staff-records.ts'
import { StaffData } from './staff-data.ts'
import { capability } from './staff-policy.ts'
import {
  current,
  manages,
  person,
  permitTool,
  postVisible,
  qualified,
  staffOf,
  trialGrant,
} from '../../domain/staff-access.ts'
import { currentRecipients, stalePersonal } from './recipients.ts'

export type StaffRuntime = {
  readonly store: StaffData['store']
  resolve(user: string, request: ChatRequest): void
}

// Apply current membership and source checks to every read, including a previous
// assignment used during execution. StaffData owns the underlying storage format.
export class StaffRecords extends StaffData {
  readonly runtime: StaffRuntime
  constructor(runtime: StaffRuntime) {
    super(runtime.store)
    this.runtime = runtime
  }
  override log(c: CaseFile, by: string, action: string, note?: string, job?: string) {
    super.log(c, by, action, note, job)
    if (c.lane === 'personal' && c.delegatedUntil && !c.scope.startsWith('sealed:')) {
      staffQueries(this.db).updateStaffCasesAlarmByTeamId({
        delegatedUntil: c.delegatedUntil,
        team: c.team,
        id: c.id,
      })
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
  verifyOutput(team: Space, e: Employee, me: Member, c: CaseFile, j: WorkItem) {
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
  override previous(c: CaseFile, e: Employee, agent: string, id: string) {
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
  delivery(team: Space, me: Member, c: CaseFile): StaffDelivery | undefined {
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
      return
    }
  }
  override board(team: Space, me: Member, x: Action): StaffBoard {
    const view = super.board(team, me, x)
    view.deliveries = staffQueries(this.db)
      .listStaffCasesBodyByTeamLane({ team: team.id, id: me.id })
      .flatMap((row) => {
        const value = this.delivery(team, me, JSON.parse(String(row.body)))
        return value ? [value] : []
      })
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
  activationReason(team: Space, e: Employee): string {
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
  confirmTrial(team: Space, me: Member, e: Employee, c: CaseFile, x: Action) {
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
  audit(team: string, by: string, action: string, e: Employee, id = '') {
    this.store.audit(team, {
      at: Date.now(),
      by,
      action,
      target: e.name,
      detail: [e.code, id].filter(Boolean).join(' · '),
    })
  }
}
