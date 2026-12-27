import { privateScope } from '../../domain/core.ts'
import { sourcesAvailable, mergeOrigins } from '../library-access/public.ts'
import { type WorkItem } from '@mira/domain/web'
import { checkPlanGrant, planGrantLost } from '../gateway/public.ts'
import { type StaffAuthority } from '@mira/domain/staff'
import { allow, required, fingerprint } from '@mira/runner/guards'
import { capability } from './staff-policy.ts'
import { laneFor, person, permitTool, postVisible, staffOf, trialGrant } from '../../domain/staff-access.ts'
import { currentRecipients } from './recipients.ts'
import type { StaffRecords } from './records.ts'

// Only the server creates assignments. Every worker entry and every runtime check
// must still be able to reconstruct the same principal and private memory scope.
export function executionContext(records: StaffRecords, j: WorkItem) {
  const a = required(j.assignment)
  const { team, me } = records.store.space(j.owner, j.team)
  const e = staffOf(team, j.owner)
  const actor = person(team, a.by)
  const c = records.caseFile(team.id, a.caseId)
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
    const rule = records.plans(team.id, e.id).find((p) => p.id === c.plan)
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
    checkPlanGrant(records.store, team, e, rule.gatewayGrant)
    allow(a.until <= (rule.gatewayGrant?.expires ?? Infinity), planGrantLost)
  }
  const pin = capability(team, e, actor, j.agent, a.lane, records.store.providers(team.id))
  allow(pin.v === j.v)
  permitTool(e, j.operation)
  const delegated = a.lane === 'personal' ? actor.id : undefined
  if (delegated)
    records.runtime.resolve(delegated, {
      id: j.agent,
      team: j.team,
      rev: j.v,
      mode: 'live',
      text: j.text,
      operation: j.operation,
    })
  const memories = a.memories.length ? records.memories(team.id, e.id, c.scope) : []
  const facts = a.memories.map(
    (p) =>
      required(
        memories.find((m) => m.id === p.id && m.rev === p.rev),
        '记忆有变化，请重新确认本次任务',
      ).text,
  )
  const origins = mergeOrigins(
    ...memories.filter((m) => a.memories.some((p) => p.id === m.id)).map((m) => m.origins),
    a.previous ? records.job(c, a.previous).origins : undefined,
  )
  allow(sourcesAvailable(team, origins, delegated ? [e.id, delegated] : [e.id]), '引用的资料已撤权')
  const previous = a.previous ? records.previous(c, e, j.agent, a.previous) : undefined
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
