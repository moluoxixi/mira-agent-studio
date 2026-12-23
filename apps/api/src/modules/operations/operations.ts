import { recordReceipt } from '../jobs/public.ts'
import { beginImpact } from '../governance/public.ts'
import type { DatabaseSync } from 'node:sqlite'
import type { Action, Run, Space } from '@mira/domain/types'
import type { Capability, Service } from '@mira/contracts/mcp'
import type { Member } from '@mira/contracts/identity'
import type { TaskStep } from '@mira/domain/execution'
import type { WorkItem } from '@mira/domain/web'
import {
  operationStates,
  outstanding,
  type BusinessView,
  type OperationRecord,
  type ReceiptView,
} from '@mira/domain/business'
import type { OperationState } from '@mira/contracts/operations'
import { allow, AppError, check, definition, fingerprint, required, text } from '../../domain/core.ts'
import {
  assertActive,
  businessRule,
  checkTool,
  dayCheck,
  eligibleForTool,
  permittedResult,
  saveBusinessSettings,
  type Operation,
} from './business-policy.ts'
import { emitEvent } from '../logs/public.ts'
import { fetchContext } from '../mcp/public.ts'
import type { Store } from '../../infrastructure/storage/store.ts'
import type { Identity } from '../connections/public.ts'
import { beginExternal, endExternal } from '../billing/public.ts'

export function initOperations(db: DatabaseSync) {
  db.exec(
    'CREATE TABLE IF NOT EXISTS operations(id TEXT PRIMARY KEY,team TEXT,job TEXT,at INTEGER,request TEXT,body TEXT);' +
      'CREATE INDEX IF NOT EXISTS operation_team ON operations(team,at);' +
      'CREATE INDEX IF NOT EXISTS operation_key ON operations(team,request);' +
      'CREATE INDEX IF NOT EXISTS operation_job ON operations(job)',
  )
}
const parse = (row: Record<string, unknown>) => JSON.parse(String(row.body)) as OperationRecord
const scope = (m: Member) => fingerprint([m.id, m.access, m.role])
export const requestKey = (user: string, nonce: string, via: string, caller = '') =>
  fingerprint([user, via, caller, nonce])
export function checkNewRequest(store: Store, team: string, key: string) {
  check(
    !store.db.prepare('SELECT 1 FROM operations WHERE team=? AND request=?').get(team, key),
    '该请求已有操作记录，请在业务回执中核实，不能重复提交',
    409,
  )
}
export function getOperation(store: Store, team: string, id: string) {
  return parse(
    required(
      store.db.prepare('SELECT body FROM operations WHERE team=? AND id=?').get(team, text(id, 128)),
      '未找到对应的业务操作',
    ),
  )
}
// The live workroom may show an explicit operation's authorised fields even
// when the generated prose is inconclusive. Never include raw MCP content,
// delegated/automatic steps, fields from a different policy, or draft replies.
export function operationResult(
  store: Store,
  team: Space,
  user: string,
  job: WorkItem,
): WorkItem['operationResult'] {
  const op = job.operation
  if (!op || job.owner !== user || job.team !== team.id || job.assignment) return
  const steps = job.progress?.steps.filter((s) => s.kind === 'operation' && !s.parent && !s.automatic)
  if (steps?.length !== 1) return
  const step = steps[0]
  if (step.service !== op.service || step.tool !== op.cap) return
  const interrupted = job.status === 'error' || job.status === 'paused'
  const done = (job.status === 'done' || interrupted) && step.status === 'done' && step.outcome === 'done'
  const denied = job.status === 'error' && step.status === 'declined' && step.outcome === 'denied'
  if (!done && !denied) return
  const service = team.services.find((s) => s.id === op.service)
  if (service?.type !== 'http') return
  try {
    const rule = checkTool(team, job.agent, user, op)
    const record = getOperation(store, team.id, step.id)
    if (
      !rule ||
      rule.revision !== record.rule ||
      record.actor !== user ||
      record.owner !== user ||
      record.state !== step.outcome ||
      record.job !== job.id ||
      record.agent !== job.agent ||
      record.service !== op.service ||
      record.tool !== op.cap ||
      record.argsHash !== fingerprint(op) ||
      record.definition !== rule.definition ||
      !record.approver ||
      record.approver === user
    )
      return
    const source = { id: step.id, kind: rule.kind, source: service.name, at: record.updated }
    if (denied) {
      if (!record.receipt || !rule.results.includes('receipt') || !rule.results.includes('status')) return
      return { ...source, fields: { status: 'denied', receipt: record.receipt } }
    }
    const sealed =
      rule.kind !== 'query' &&
      !!record.receipt &&
      rule.results.includes('receipt') &&
      rule.results.includes('status')
    const closable =
      interrupted &&
      sealed &&
      job.via === 'web' &&
      !job.caller &&
      !job.pauseReason &&
      job.progress?.steps.length === 1 &&
      !job.files.length &&
      !job.receiptClosedAtRevision
    // The business ledger may have committed before the final step payload
    // was saved. In that case only the confirmed, authorised receipt survives.
    if (!step.result?.length && sealed && (interrupted || job.receiptClosedAtRevision)) {
      return {
        ...source,
        fields: { status: 'done', receipt: record.receipt! },
        ...(closable ? { canClose: true } : {}),
      }
    }
    if (step.result?.length !== 1 || step.result[0].origin) return
    // Stored step data was already filtered by permittedResult during dispatch.
    // Apply the same field allowlist again, without reading any submitted arguments.
    const row: unknown = JSON.parse(step.result[0].text)
    if (!row || typeof row !== 'object' || Array.isArray(row)) return
    const fields: Record<string, string | number | boolean> = {}
    for (const [key, value] of Object.entries(row)) {
      if (
        !rule.results.includes(key) ||
        !['string', 'number', 'boolean'].includes(typeof value) ||
        String(value).length > 512 ||
        (typeof value === 'number' && !Number.isFinite(value))
      )
        return
      fields[key] = value
    }
    if (!Object.keys(fields).length) return
    if (sealed && (fields.status !== 'done' || fields.receipt !== record.receipt)) return
    return { ...source, fields, ...(closable ? { canClose: true } : {}) }
  } catch (error) {
    if (error instanceof AppError || error instanceof SyntaxError) return
    throw error
  }
}
function storeRecord(store: Store, r: OperationRecord) {
  store.db
    .prepare(
      'INSERT INTO operations(id,team,job,at,request,body) VALUES(?,?,?,?,?,?) ON CONFLICT(id) DO UPDATE SET at=excluded.at,body=excluded.body',
    )
    .run(r.id, r.team, r.job, r.at, r.request, JSON.stringify(r))
  store.touch(r.team)
}
function audit(store: Store, r: OperationRecord) {
  recordReceipt(store.db, r)
  const state = r.state
  emitEvent(store, r.team, {
    id: 'op-' + r.id + '-' + state + '-' + r.updated,
    kind: 'mcp',
    source: 'operations',
    action: r.checkedBy ? 'reconcile' : 'operation',
    status:
      state === 'sending'
        ? 'running'
        : state === 'unknown'
          ? 'uncertain'
          : state === 'accepted'
            ? 'waiting'
            : state === 'denied'
              ? 'rejected'
              : state,
    actor: r.checkedBy || r.actor,
    owner: r.owner,
    job: r.job,
    trace: r.trace,
    run: r.run,
    agent: r.agent,
    version: r.version,
    service: r.service,
    tool: r.tool,
    definition: r.definition,
    caseId: r.staffCase,
    staff: r.lane ? r.owner : undefined,
    lane: r.lane,
    approval: r.approval,
    approver: r.approver,
    receipt: r.receipt,
    operation: r.id,
    ms: r.updated - r.at,
    step: r.id,
    evidence: r.evidence ? [r.evidence] : undefined,
    corrects: r.previous,
    delivery:
      state === 'unknown'
        ? 'unknown'
        : state === 'unavailable'
          ? 'unsent'
          : state === 'sending' || state === 'accepted'
            ? 'sent'
            : 'confirmed',
  })
}
export function recoverOperations(store: Store): void {
  if (!store.db.isTransaction) return store.atomic(() => recoverOperations(store))
  for (const row of store.db
    .prepare("SELECT body FROM operations WHERE json_extract(body,'$.state')='sending'")
    .all()) {
    const r = parse(row)
    r.state = 'unknown'
    r.updated = Math.max(Date.now(), r.updated + 1)
    storeRecord(store, r)
    audit(store, r)
  }
}
export function replacement(store: Store, t: Space, me: Member, id: string) {
  const prev = getOperation(store, t.id, id)
  allow(prev.owner === me.id && prev.actorScope === scope(me) && !prev.lane, '请由原办理人核对原单后另行申请')
  check(prev.state === 'done' && !prev.next, '原单尚未核对成功或已关联补救操作')
  return prev
}
type Start = {
  store: Store
  team: Space
  run: Run
  actor: Identity
  service: Service
  cap: Capability
  op: Operation
  step: TaskStep
}
function runningJob({ store, run, team }: Start) {
  const j: WorkItem | undefined = run.job
    ? JSON.parse(
        String(
          required(store.db.prepare('SELECT body FROM jobs WHERE team=? AND id=?').get(team.id, run.job))
            .body,
        ),
      )
    : undefined
  if (j) allow(j.owner === run.user && j.status === 'running', '任务已停止')
  return j
}

// Only an explicit, individually approved write may get an input-bound grant.
// Recheck the live job here and again in begin() before the tool call.
function approvedInput(x: Start) {
  const j = runningJob(x)
  const seal = j?.approvalSeal
  if (!j?.operation || !seal || j.assignment || x.step.automatic || x.cap.readOnly) return
  const { team } = x.store.space(x.run.user, x.team.id)
  const rule = checkTool(team, x.run.agentId, x.run.user, x.op, x.actor.user)
  if (!rule || rule.kind === 'query') return
  allow(
    j.owner === x.actor.user &&
      j.agent === x.run.agentId &&
      j.operation.service === x.op.service &&
      j.operation.cap === x.op.cap &&
      fingerprint(j.operation.args) === fingerprint(x.op.args) &&
      seal.by !== j.owner &&
      seal.by === j.approvedBy &&
      seal.proof &&
      Date.now() < seal.at + 86400000 &&
      team.members.some((m) => m.id === seal.by && eligibleForTool(team, m, x.op)),
    '操作参数或审批已变化，请重新提交',
  )
  const pairs = Object.keys(x.op.args)
    .sort()
    .map((k) => [k, x.op.args[k]])
  return { reviewer: seal.by, inputsSha256: fingerprint(pairs) }
}
function begin(x: Start) {
  const { store, run, actor, op, step: s, cap, service } = x
  return store.atomic(() => {
    const { team, me } = store.space(run.user, x.team.id)
    const rule = checkTool(team, run.agentId, run.user, op, actor.user)
    const j = runningJob(x)
    const approver = s.approvedBy || j?.approvalSeal?.by
    const approval = s.proof || j?.approvalSeal?.proof
    if (rule || service.approval || (service.type === 'http' && j)) {
      allow(
        j &&
          approval &&
          approver &&
          approver !== run.user &&
          approver !== j.assignment?.by &&
          team.members.some((m) => m.id === approver && eligibleForTool(team, m, op)),
        '操作缺少有效的独立审批',
      )
    }
    const amount = rule?.amountField ? Number(op.args[rule.amountField]) : undefined
    const key = requestKey(run.user, j?.messageId || j?.id || run.id, j?.via || 'web', j?.caller)
    const existing = store.db.prepare('SELECT body FROM operations WHERE id=?').get(s.id)
    if (existing) {
      const prev = parse(existing)
      check(
        prev.state === 'unavailable' &&
          prev.job === j?.id &&
          prev.request === key &&
          prev.argsHash === fingerprint(op) &&
          prev.actorScope === scope(me),
        '操作已提交，请先核对业务回执',
        409,
      )
    }
    if (rule) dayCheck(store, team, rule, amount || 0)
    const now = Date.now()
    const record: OperationRecord = {
      id: s.id,
      team: team.id,
      job: j?.id || run.id,
      at: now,
      updated: now,
      owner: run.user,
      actor: actor.user,
      actorScope: scope(me),
      staffCase: run.staffCase,
      lane: j?.assignment?.lane,
      delegate: j?.assignment?.by,
      agent: run.agentId,
      version: run.v || 0,
      service: service.id,
      tool: cap.id,
      definition: definition(cap),
      argsHash: fingerprint(op),
      amount,
      approval,
      approver,
      run: run.id,
      trace: run.trace,
      state: 'sending',
      rule: rule?.revision,
      request: key,
    }
    if (j?.replaces && !s.automatic) {
      const prev = getOperation(store, team.id, j.replaces)
      if (prev.next !== s.id) replacement(store, team, me, prev.id)
      record.previous = prev.id
      prev.next = record.id
      storeRecord(store, prev)
    }
    storeRecord(store, record)
    audit(store, record)
    return record
  })
}
function reference(value: unknown) {
  const id = text(value, 96)
  check(/^[\p{L}\p{N}_.\/-]+$/u.test(id) && !/^eyJ|^bearer|^sk-/i.test(id), '请仅登记业务单号或凭证编号')
  return id
}
function finish(store: Store, r: OperationRecord, state: OperationState, receipt?: string) {
  return store.atomic(() => {
    const current = getOperation(store, r.team, r.id)
    if (current.state !== 'sending') return current.state
    current.state = state
    current.updated = Math.max(Date.now(), current.updated + 1)
    current.receipt = receipt
    storeRecord(store, current)
    audit(store, current)
    return state
  })
}
export type ToolResponse = { isError?: unknown; structuredContent?: unknown; _meta?: unknown }
function facts(result: ToolResponse) {
  const payload = result.structuredContent
  return (payload && typeof payload === 'object' && !Array.isArray(payload) ? payload : {}) as Record<
    string,
    unknown
  >
}
function disposition(result: ToolResponse, write: boolean): OperationState {
  const r = facts(result)
  if (r.code === 'BUSINESS_DENIED' || r.status === 'denied') return 'denied'
  if (r.code === 'INVALID_ARGUMENT' || r.status === 'invalid') return 'invalid'
  if (r.code === 'SERVICE_UNAVAILABLE' && r.delivered === false) return 'unavailable'
  if (result.isError) return 'unknown'
  if (r.status === 'accepted' || r.status === 'pending') return 'accepted'
  if (write && !(r.status === 'done' && r.receipt)) return 'unknown'
  return 'done'
}

// The request is durable before the business call. Once sent, only an explicit
// non-delivery response permits retry. Losing the response never implies failure.
export function operationHooks(x: Start, guard: () => void) {
  let record: OperationRecord | undefined
  const { step: s, store, op, cap, team } = x
  return {
    approvedInput() {
      guard()
      return approvedInput(x)
    },
    async beforeDispatch() {
      guard()
      record = begin(x)
      if (store.control) await store.control.flush()
      guard()
      s.outcome = 'sending'
    },
    onResponse(response: ToolResponse) {
      guard()
      const rule = businessRule(team, op)
      const write = !!rule && rule.kind !== 'query'
      const data = facts(response)
      if (write || data.operationId !== undefined)
        allow(data.operationId === s.id, '业务回执与操作编号不匹配，请核对')
      const state = disposition(response, write)
      const receipt = data.receipt !== undefined ? reference(data.receipt) : undefined
      const result = state === 'done' ? permittedResult(rule, response.structuredContent, op, cap) : undefined
      s.outcome = finish(store, required(record), state, receipt)
      if (s.outcome !== 'done')
        throw new AppError(
          operationStates[s.outcome] + (outstanding(s.outcome) ? '，请核对回执，切勿重复办理' : ''),
          409,
        )
      return result
    },
    failed() {
      if (
        s.outcome === 'done' ||
        s.outcome === 'denied' ||
        s.outcome === 'invalid' ||
        s.outcome === 'accepted'
      )
        return
      const state = s.outcome === 'sending' ? 'unknown' : 'unavailable'
      s.outcome = record ? finish(store, record, state) : state
    },
  }
}

const currentApproval = (t: Space, m: Member, r: OperationRecord) =>
  m.id !== r.owner && m.id !== r.delegate && eligibleForTool(t, m, { service: r.service, cap: r.tool })
const sameOwner = (m: Member, r: OperationRecord) => m.id === r.owner && scope(m) === r.actorScope
function lookupContext(store: Store, teamId: string, user: string, id: string) {
  const { team, me } = store.space(user, teamId)
  const r = getOperation(store, team.id, id)
  allow(sameOwner(me, r) && !r.lane && ['accepted', 'unknown'].includes(r.state), '请由原办理人核对未结操作')
  const rule = required(businessRule(team, { service: r.service, cap: r.tool }), '未配置查单，请转人工核对')
  const service = required(team.services.find((s) => s.id === r.service))
  const cap = required(
    service.capabilities.find(
      (c) => c.id === rule.receiptTool && c.readOnly && service.allowed.includes(c.id),
    ),
    '该服务未开放只读查单',
  )
  assertActive(team, r.agent, user, service, cap.id)
  assertActive(team, r.agent, user, service, r.tool)
  allow(
    rule.enabled &&
      rule.until > Date.now() &&
      rule.revision === r.rule &&
      rule.people.includes(user) &&
      service.enabled &&
      team.agents.some((a) => a.id === r.agent && a.live && !a.revoked?.includes(user)),
    '查询授权已变化，请联系负责人核对',
  )
  const endpoint = required(store.registry.get(team.id, service.source))
  allow(endpoint.target, '需要按本人业务身份查询')
  return { team, r, service, cap, endpoint }
}
function reconcile(
  store: Store,
  teamId: string,
  user: string,
  id: string,
  state: 'done' | 'denied',
  receipt: string,
  evidence: string,
  manual: boolean,
) {
  store.atomic(() => {
    const { team, me } = store.space(user, teamId)
    const r = getOperation(store, team.id, id)
    allow(manual ? currentApproval(team, me, r) : sameOwner(me, r))
    if (r.checkedBy && r.state === state && r.receipt === receipt && r.evidence === evidence) return
    check(['accepted', 'unknown'].includes(r.state), '仅可核对尚未结案的操作', 409)
    r.updated = Math.max(Date.now(), r.updated + 1)
    r.state = state
    r.receipt = receipt
    r.evidence = evidence
    r.checkedBy = user
    storeRecord(store, r)
    const row = store.db.prepare('SELECT body FROM jobs WHERE id=? AND team=?').get(r.job, team.id)
    if (row) {
      const j = JSON.parse(String(row.body)) as WorkItem
      const s = j.progress?.steps.find((s) => s.id === r.id)
      if (s && j.status !== 'running') {
        s.status = state === 'done' ? 'done' : 'declined'
        s.outcome = state
        s.updated = r.updated
        s.detail = '已核对 · ' + operationStates[state] + ' · ' + r.id.slice(-8)
        j.error = s.detail + '，后续步骤未自动执行'
        j.updated = Math.max(r.updated, j.updated + 1)
        j.history.push({ at: r.updated, text: j.error })
        store.db
          .prepare('UPDATE jobs SET updated=?,body=? WHERE id=?')
          .run(j.updated, JSON.stringify(j), r.job)
      }
    }
    audit(store, r)
    store.audit(teamId, {
      at: r.updated,
      by: me.name,
      action: manual ? '人工核对回执' : '业务查单结案',
      target: r.id,
      detail: operationStates[state],
    })
  })
}
async function lookup(store: Store, teamId: string, user: string, id: string, login?: string) {
  const current = () => lookupContext(store, teamId, user, id)
  const { team, r, service, cap, endpoint } = current()
  const actor = store.identity(user, teamId, r.trace, login)
  const run = JSON.parse(
    String(
      required(
        store.db.prepare('SELECT body FROM runs WHERE id=? AND team=?').get(r.run, teamId),
        '运行记录已清理，请转人工核对',
      ).body,
    ),
  ) as Run
  const call = beginExternal(store, team, run, { kind: 'mcp', service: r.service })
  let success = false
  try {
    let data: Record<string, unknown> = {}
    await fetchContext(
      teamId,
      service,
      [cap],
      { service: r.service, cap: cap.id, args: { operationId: r.id } },
      AbortSignal.timeout(20000),
      current,
      {
        endpoint,
        actor,
        onResponse(resp) {
          current()
          check(!resp.isError, '查询未成功，请稍后再试')
          data = facts(resp)
          return '已查收'
        },
      },
    )
    current()
    allow(data.operationId === r.id, '查单返回的编号不一致')
    if (data.status === 'done' || data.status === 'denied')
      reconcile(store, teamId, user, id, data.status, reference(data.receipt), 'lookup-' + r.id, false)
    else check(data.status === 'pending' || data.status === 'accepted', '查单未返回确定结果，请人工核对')
    success = true
  } catch (err) {
    if (err instanceof AppError) throw err
    throw new AppError('查单暂时不可用，请稍后重试或转人工核对', 502)
  } finally {
    endExternal(store, team, run, call, { status: success ? 'done' : 'error' })
  }
}

export function businessView(store: Store, user: string, teamId: string): BusinessView {
  const { team, me } = store.space(user, teamId)
  const receipts: ReceiptView[] = []
  for (const row of store.db
    .prepare('SELECT body FROM operations WHERE team=? ORDER BY at DESC')
    .iterate(teamId)) {
    const r = parse(row)
    const own = sameOwner(me, r),
      review = currentApproval(team, me, r)
    if (!own && !review) continue
    const {
      id,
      job,
      at,
      updated,
      state,
      approval,
      receipt,
      evidence,
      checkedBy,
      previous,
      next,
      agent,
      service,
      tool,
      approver,
      owner,
    } = r
    const open = state === 'accepted' || state === 'unknown'
    let canLookup = false
    if (own && open) {
      try {
        lookupContext(store, teamId, user, id)
        canLookup = true
      } catch {
        /* Manual only. */
      }
    }
    receipts.push({
      id,
      job,
      at,
      updated,
      state,
      approval,
      receipt,
      evidence,
      checkedBy,
      previous,
      next,
      agent,
      service,
      tool,
      approver,
      owner,
      canCheck: open && review,
      canLookup,
    })
  }
  return {
    receipts,
    settings: me.role === 'owner' ? team.business || { revision: 0, rules: [], stops: [] } : undefined,
  }
}
export async function businessApi(store: Store, user: string, x: Action, login?: string) {
  const teamId = text(x.team)
  if (x.op === 'lookup') await lookup(store, teamId, user, text(x.id, 128), login)
  else if (x.op === 'check') {
    check(x.state === 'done' || x.state === 'denied', '请明确核对结论')
    reconcile(
      store,
      teamId,
      user,
      text(x.id, 128),
      x.state,
      reference(x.receipt),
      reference(x.evidence),
      true,
    )
  } else if (x.op !== 'list') {
    store.atomic(() => {
      const { team, me } = store.space(user, teamId)
      const finish = beginImpact(store, user, team, x)
      saveBusinessSettings(store, team, me, x)
      finish()
    })
  }
  return businessView(store, user, teamId)
}
