import type { Charge, Decision } from '@mira/domain/billing'
import { gatewayPeople, type GatewayEvent } from '@mira/domain/gateway'
import type { LogInput, LogKind, LogStatus } from '@mira/domain/logs'
import type { Run, Audit, Space } from '@mira/domain/types'
import type { WorkItem } from '@mira/domain/web'
import type { StaffCase } from '@mira/domain/staff'
import type { TaskStep } from '@mira/domain/execution'
import { digest, fingerprint } from '@mira/runner/guards'
import { actions, eventKey, failureStatuses, outcome } from './logs-safe.ts'

export const logSources = [
  'billingEntries',
  'gatewayEvents',
  'billingCalls',
  'audit',
  'runs',
  'jobs',
  'staffCases',
] as const
export type LogSource = (typeof logSources)[number]

function uniqueMember(team: Space, name: string) {
  const matches = team.members.filter((m) => m.name === name)
  return matches.length === 1 ? matches[0].id : undefined
}
function runEvents(r: Run): LogInput[] {
  const common = {
    root: r.job || r.trace || r.parent || r.id,
    job: r.job,
    run: r.id,
    parent: r.parent,
    trace: r.trace,
    telemetryId: r.telemetryId,
    actor: r.user,
    owner: r.user,
    staff: r.staffCase ? r.user : undefined,
    dispatcher: r.commissionedBy,
    caseId: r.staffCase,
    lane: r.commissionedBy && !r.staffCase ? ('personal' as const) : undefined,
    agent: r.agentId,
    version: r.v ?? undefined,
    model: r.modelId,
  }
  const status = r.status === 'error' ? outcome(r.error) : r.status
  const at = r.at + (r.ms || 0)
  const events: LogInput[] = [
    {
      ...common,
      id: eventKey('run', r.id, r.status),
      kind: r.parent ? 'agent' : 'run',
      source: r.modelId === 'a2a' ? 'a2a' : 'runtime',
      status,
      at,
      ms: r.ms,
      action: r.status === 'running' ? '开始运行' : '结束运行',
    },
  ]
  if (r.status === 'error') {
    const source = /工作区|隔离|执行环境/.test(r.error || '')
      ? 'environment'
      : r.modelId === 'a2a'
        ? 'a2a'
        : /MCP|回执/.test(r.error || '')
          ? 'mcp'
          : /模型/.test(r.error || '')
            ? 'model'
            : 'runtime'
    events.push({
      ...common,
      id: eventKey('failure', r.id),
      kind: 'system',
      target: events[0].id,
      source,
      status,
      code: 'RUN_' + status.toUpperCase(),
      ms: r.ms,
      at,
    })
  }
  if (r.status !== 'running')
    r.steps?.forEach((s, i) => {
      const source = /模型排队/.test(s.label)
        ? 'queue'
        : /隔离|工作区/.test(s.label)
          ? 'environment'
          : /^MCP/.test(s.label)
            ? 'mcp'
            : /协作/.test(s.label)
              ? 'agent'
              : /模型|首字/.test(s.label)
                ? 'model'
                : 'runtime'
      events.push({
        ...common,
        id: eventKey('phase', r.id, i),
        step: r.id + '.' + (i + 1),
        kind: 'run',
        source,
        status: s.label === '工作区回收待确认' ? 'unavailable' : 'done',
        action: '执行步骤',
        at,
        ms: s.ms,
      })
    })
  return events
}
const stages: Record<string, LogStatus> = {
  review: 'approval',
  ready: 'approved',
  input: 'waiting',
  declined: 'rejected',
  unknown: 'uncertain',
  refused: 'rejected',
  failed: 'error',
  cancelPending: 'pending',
}
function stepEvents(j: WorkItem, s: TaskStep, base: Partial<LogInput>): LogInput[] {
  const local = s as TaskStep & {
    service?: string
    tool?: string
    cap?: string
    definition?: string
    operation?: string
    call?: string
    delivery?: LogInput['delivery']
    code?: string
  }
  const kind: LogKind =
    s.kind === 'library'
      ? 'knowledge'
      : s.kind === 'operation' || s.kind === 'resource'
        ? 'mcp'
        : s.kind === 'agent' || s.kind === 'review'
          ? 'agent'
          : 'run'
  const status: LogStatus = s.outcome
    ? (
        {
          sending: 'running',
          accepted: 'waiting',
          done: 'done',
          denied: 'rejected',
          invalid: 'invalid',
          unknown: 'uncertain',
          unavailable: 'unavailable',
        } as const
      )[s.outcome]
    : stages[s.status] || (s.status === 'error' ? outcome(s.detail) : (s.status as LogStatus))
  const operation = s.kind === 'operation' ? local.operation || s.id : undefined
  const approval = s.proof || s.approvedBy || s.status === 'review' ? s.id : j.approvalSeal ? j.id : undefined
  const entry: LogInput = {
    ...base,
    id: eventKey('step', j.id, s.id, s.updated, status, s.remoteStatus),
    kind,
    status,
    source: s.kind === 'agent' && s.peerId ? 'a2a' : s.kind,
    at: s.updated,
    ms: Math.max(0, s.updated - s.at),
    action:
      s.kind === 'review'
        ? '协作复核'
        : s.kind === 'agent'
          ? status === 'pending' || status === 'cancelled'
            ? '取消协作'
            : s.remoteId
              ? '外部协作'
              : '任务派发'
          : kind === 'knowledge'
            ? '知识检索'
            : operation && status === 'done'
              ? '操作回执'
              : '执行步骤',
    run: s.runId || j.runId,
    step: s.id,
    parent: s.parent,
    remote: s.remoteId,
    remoteStatus: s.remoteStatus,
    definition: local.definition || s.binding,
    ...(s.kind === 'agent'
      ? { parentAgent: j.agent, parentVersion: j.v, agent: s.peerId || j.agent, version: s.peerVersion }
      : {}),
    operation,
    approval,
    approver: s.approvedBy || j.approvedBy,
    proof: s.proof || j.approvalSeal?.proof,
    code: local.code,
    call: local.call,
    service: local.service || (operation ? j.operation?.service : undefined),
    tool: local.tool || local.cap || (operation ? j.operation?.cap : undefined),
    delivery:
      local.delivery ||
      (operation
        ? status === 'uncertain'
          ? 'unknown'
          : status === 'done'
            ? 'confirmed'
            : status === 'unavailable'
              ? 'unsent'
              : s.outcome === 'accepted'
                ? 'sent'
                : status === 'rejected' || status === 'invalid' || status === 'denied'
                  ? 'blocked'
                  : undefined
        : undefined),
    fields: operation ? Object.keys(s.args || {}) : undefined,
    evidence: approval
      ? s.origins?.flatMap((o) => (o.doc ? [eventKey(o.library, o.doc, o.version, o.part)] : []))
      : undefined,
  }
  if (kind !== 'knowledge') return [entry]
  const hits = s.result?.flatMap((f) => (f.origin ? [f.origin] : [])) || []
  if (!hits.length)
    return [{ ...entry, hits: 0, status: status === 'done' ? 'miss' : status, library: local.service }]
  return hits.map((hit, i) => ({
    ...entry,
    id: eventKey(entry.id, i),
    hits: hits.length,
    library: hit.library,
    doc: hit.doc,
    docVersion: hit.version,
    part: hit.part,
    origin: hit.external || hit.link ? 'external' : 'local',
  }))
}
function jobEvents(j: WorkItem): LogInput[] {
  const a = j.assignment
  const base = {
    root: j.id,
    job: j.id,
    owner: j.owner,
    actor: j.owner,
    agent: j.agent,
    version: j.v,
    staff: a ? j.owner : undefined,
    caseId: a?.caseId,
    lane: a?.lane,
    dispatcher: a?.by,
    attempt: j.attempt,
    trace: j.progress?.trace,
  }
  const status =
    j.status === 'error'
      ? j.progress?.steps.some((s) => s.status === 'uncertain')
        ? 'uncertain'
        : j.progress?.steps.some((s) => s.status === 'done')
          ? 'partial'
          : outcome(j.error)
      : j.status
  const recent = j.history?.at(-1)
  const record: LogInput = {
    ...base,
    id: eventKey('job', j.id, j.attempt, j.status, recent?.at ?? j.created),
    kind: 'run',
    source: 'jobs',
    at: recent?.at || j.updated,
    run: recent?.runId || j.runId,
    status,
    ms: j.ms,
    action:
      j.status === 'approval'
        ? '审批申请'
        : j.status === 'queued' && j.approvedBy
          ? '恢复执行'
          : j.status === 'queued' && j.attempt > 1
            ? '任务重试'
            : j.history?.length === 1
              ? '任务交办'
              : '任务状态',
    approval: j.needsApproval || j.approvedBy ? j.id : undefined,
    approver: j.approvedBy,
    proof: j.approvalSeal?.proof,
    service: j.operation?.service,
    tool: j.operation?.cap,
  }
  const steps = (j.progress?.steps || []).flatMap((s) => stepEvents(j, s, base))
  const events = [record, ...steps]
  // Keep the failing step addressable even when the task as a whole is
  // only partially successful, or never started a run.
  for (const step of steps) {
    if (!failureStatuses.has(step.status)) continue
    events.push({
      ...step,
      id: eventKey('step-failure', step.id),
      kind: 'system',
      target: step.id,
      code: step.code || 'STEP_' + step.status.toUpperCase(),
    })
  }
  if (!steps.length && !record.run && failureStatuses.has(record.status)) {
    events.push({
      ...record,
      id: eventKey('queue-failure', record.id),
      kind: 'system',
      source: 'queue',
      target: record.id,
      code: 'QUEUE_' + record.status.toUpperCase(),
    })
  }
  if (j.approvalSeal)
    events.push({
      ...base,
      id: eventKey('approval', j.id, j.approvalSeal.at),
      kind: 'audit',
      source: 'jobs',
      at: j.approvalSeal.at,
      status: 'approved',
      action: '审批决定',
      approval: j.id,
      proof: j.approvalSeal.proof,
      actor: j.approvalSeal.by,
      approver: j.approvalSeal.by,
      service: j.operation?.service,
      tool: j.operation?.cap,
      decision: 'approved',
    })
  return events
}

function staffEvents(c: StaffCase, team: Space): LogInput[] {
  const employee = team.employees?.find((e) => e.id === c.staff)
  const base = {
    staff: c.staff,
    lane: c.lane,
    caseId: c.id,
    agent: c.agent,
    plan: c.plan,
    businessEvent: c.event?.id,
    owner: c.staff,
  }
  const events = c.events.map((v, i): LogInput => {
    const action = /人工接管|转人工/.test(v.action)
      ? '人工接管'
      : /回执/.test(v.action)
        ? '协办回执'
        : /协办|接单/.test(v.action)
          ? '协办邀请'
          : /结案/.test(v.action)
            ? '事项结案'
            : /试岗/.test(v.action)
              ? '试岗确认'
              : /移交/.test(v.action)
                ? '岗位交接'
                : /提醒|超时/.test(v.action)
                  ? '到期提醒'
                  : i === 0 && c.event
                    ? '业务事件'
                    : i === 0 && c.plan
                      ? '工作计划'
                      : v.job
                        ? '任务交办'
                        : '岗位办理'
    const status: LogStatus =
      action === '人工接管'
        ? 'human'
        : action === '事项结案'
          ? 'closed'
          : /取消/.test(v.action)
            ? 'cancelled'
            : /超时/.test(v.action)
              ? 'timeout'
              : /失败/.test(v.action)
                ? 'error'
                : /待审批/.test(v.action)
                  ? 'approval'
                  : /等待|待确认/.test(v.action)
                    ? 'waiting'
                    : /运行中/.test(v.action)
                      ? 'running'
                      : 'done'
    const actor = uniqueMember(team, v.by) || eventKey('account', v.by)
    return {
      ...base,
      id: eventKey('staff', c.id, i, v.at),
      kind: 'staff',
      source: 'staff',
      status,
      action,
      actor,
      dispatcher: v.job ? actor : undefined,
      at: v.at,
      job: v.job,
      root: v.job,
      receipt: action === '协办回执' ? eventKey('receipt', c.id, i) : undefined,
    }
  })
  const trial = c.confirmation || employee?.trial
  if (trial?.caseId === c.id)
    events.push({
      ...base,
      id: eventKey('trial', c.id, trial.at),
      kind: 'staff',
      source: 'staff',
      action: '试岗确认',
      status: 'approved',
      root: trial.job,
      job: trial.job,
      at: trial.at,
      agent: trial.agent,
      version: trial.v,
      actor: trial.by,
      approver: trial.by,
      approval: trial.caseId,
      proof: trial.proof,
    })
  return events
}

function auditEvents(a: Audit & { id?: string; actor?: string }, team: Space, row: number): LogInput[] {
  // Cost details come from the corresponding immutable decision, never its public mirror.
  if (a.id && a.by === '运营中心') return []
  const action = actions.has(a.action) ? a.action : '团队变更'
  const approval = ['提交任务审批', '批准执行', '驳回执行'].includes(action)
  const parts = (a.detail || '').split(' · ')
  const job = approval && /^[\w-]{16}$/.test(parts[0]) ? parts[0] : undefined
  const actor = a.actor || uniqueMember(team, a.by) || eventKey('account', a.by)
  const employee = team.employees?.find((e) => e.name === a.target && e.code === parts[0])
  const target =
    employee?.id ||
    uniqueMember(team, a.target) ||
    team.agents.find((v) => v.draft.name === a.target)?.id ||
    team.services.find((v) => v.name === a.target)?.id ||
    (team.name === a.target ? team.id : undefined) ||
    eventKey('target', a.target)
  const status =
    action === '批准执行'
      ? 'approved'
      : action === '驳回执行'
        ? 'rejected'
        : action.includes('审批')
          ? 'approval'
          : /移除成员|停用|撤销/.test(action)
            ? 'revoked'
            : 'done'
  return [
    {
      id: a.id || eventKey('audit', team.id, row),
      at: a.at,
      kind: 'audit',
      source: 'audit',
      status,
      action,
      actor,
      target,
      root: job,
      job,
      staff: employee?.id,
      caseId: employee && /交办|结案|接管|回执/.test(a.action) ? parts[1] : undefined,
      approval: job,
      approver: approval && status !== 'approval' ? actor : undefined,
      step: job && parts[1]?.length === 16 ? parts[1] : undefined,
      proof: job && /^[a-f0-9]{64}$/.test(parts.at(-1) || '') ? parts.at(-1) : undefined,
      version: /^v\d+$/.test(a.detail) ? Number(a.detail.slice(1)) : undefined,
    },
  ]
}

function chargeEvents(c: Charge, team: Space): LogInput[] {
  if (c.status === 'reserved' || c.status === 'void' || c.status === 'running') return []
  const model = c.kind === 'model'
  const stamp = model && team.modelStamps?.[c.model]
  return [
    {
      id: 'call-' + digest(c.id).slice(0, 32),
      kind: model
        ? 'model'
        : c.kind === 'knowledge'
          ? 'knowledge'
          : c.kind === 'mcp'
            ? 'mcp'
            : c.kind === 'a2a'
              ? 'agent'
              : 'run',
      action: model ? '模型请求' : '外部调用',
      source: c.kind,
      status: c.status,
      at: c.at,
      ms: (c.end || c.at) - c.at,
      call: c.id,
      root: c.root,
      run: c.run,
      trace: c.trace,
      parent: c.parent,
      staff: c.employee,
      caseId: c.staffCase,
      actor: c.employee || c.user,
      owner: c.user,
      agent: c.agent,
      model: c.model || undefined,
      modelVersion: stamp && stamp <= c.at ? String(stamp) : undefined,
      purpose: model
        ? c.purpose === 'live'
          ? 'answer'
          : c.purpose === 'retry'
            ? 'retry'
            : c.purpose
        : undefined,
      receipt: c.receipt,
      service: c.service,
      library: c.kind === 'knowledge' ? c.service : undefined,
      origin: c.kind === 'knowledge' ? 'external' : undefined,
    },
  ]
}
function costEvents(d: Decision): LogInput[] {
  const rule = (d.after || d.before || {}) as {
    id?: string
    limit?: string
    calls?: number
    tokens?: number
    cost?: number
    rule?: string
    revision?: number
    metric?: string
    amount?: number
    owner?: string
  }
  const status = /驳回|拒绝/.test(d.action)
    ? 'rejected'
    : /拦截|超额/.test(d.action)
      ? 'limited'
      : /恢复/.test(d.action)
        ? 'recovered'
        : /批准|同意/.test(d.action)
          ? 'approved'
          : /放行/.test(d.action)
            ? 'allowed'
            : /申请/.test(d.action)
              ? 'approval'
              : /收回|到期/.test(d.action)
                ? 'revoked'
                : 'done'
  const code =
    status !== 'limited'
      ? undefined
      : /价格|定价/.test(d.reason)
        ? 'PRICE_REQUIRED'
        : /过快|每分钟/.test(d.reason)
          ? 'RATE_LIMIT'
          : /Token/.test(d.reason)
            ? 'TOKEN_LIMIT'
            : /费用/.test(d.reason)
              ? 'COST_LIMIT'
              : /次数/.test(d.reason)
                ? 'CALL_LIMIT'
                : 'POLICY_LIMIT'
  return [
    {
      id: d.id,
      kind: 'audit',
      source: 'billing',
      at: d.at,
      status,
      action: actions.has(d.action) ? d.action : status === 'limited' ? '超额拦截' : '策略决定',
      actor: d.by,
      receiver: /运营告警$/.test(d.action) ? rule.owner : undefined,
      count: d.count,
      target: d.target,
      root: d.root,
      run: d.run,
      call: d.call,
      receipt: d.receipt,
      caseId: d.staffCase,
      policy: rule.rule || rule.limit || rule.id || d.target,
      policyVersion: rule.revision || fingerprint([d.before, d.after]),
      decision: status,
      approval: /提额|临时额度/.test(d.action) ? d.target : undefined,
      approver: /批准|驳回/.test(d.action) ? d.by : undefined,
      code,
      limit: d.call ? undefined : (rule.amount ?? rule.calls ?? rule.cost),
      fields: rule.metric ? [rule.metric] : undefined,
    },
  ]
}
function gatewayEvents(g: GatewayEvent): LogInput[] {
  const principal = g.principal && gatewayPeople[g.principal]
  const status = /撤|停用/.test(g.action)
    ? 'revoked'
    : ({ 允许: 'allowed', 拒绝: 'denied', 限流: 'limited', 待核对: 'uncertain' } as const)[g.decision]
  return [
    {
      id: g.id,
      kind: g.call ? 'mcp' : 'audit',
      source: 'gateway',
      action: g.call ? '外部调用' : status === 'revoked' ? '撤销授权' : '策略决定',
      status,
      at: g.at,
      call: g.call,
      operation: g.operation,
      service: g.service,
      actor: g.principal === 'verified' ? g.by : principal?.actor || g.by,
      dispatcher: g.by,
      decision: status,
      tool: g.capability,
      enterprise: g.enterprise,
      application: g.app,
      delegation: g.grant,
      policyVersion: g.revision,
      version: g.version,
      receiver: g.receiver,
      ms: g.ms,
      delivery:
        status === 'uncertain'
          ? 'unknown'
          : status === 'denied' || status === 'limited'
            ? 'blocked'
            : undefined,
    },
  ]
}

export function projectSource(source: LogSource, body: string, team: Space, row: number): LogInput[] {
  const value = JSON.parse(body)
  switch (source) {
    case 'runs':
      return runEvents(value)
    case 'jobs':
      return jobEvents(value)
    case 'staffCases':
      return staffEvents(value, team)
    case 'audit':
      return auditEvents(value, team, row)
    case 'billingCalls':
      return chargeEvents(value, team)
    case 'billingEntries':
      return costEvents(value)
    case 'gatewayEvents':
      return value.team === team.id ? gatewayEvents(value) : []
  }
}
