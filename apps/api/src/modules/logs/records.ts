import { isEditor, canPublish, type Run, type Audit, type Action } from '@mira/domain/types'
import { logStatuses } from '@mira/domain/logs'
import type { Store } from '../../infrastructure/storage/store.ts'
import { allow, number, text, check } from '../../domain/core.ts'
import { logRef, outcome } from './logs-safe.ts'
import { runVisibility } from './logs-access.ts'
import { auditLog } from './logs-data.ts'

export { runVisibility }
const stages = new Set([
  '草稿协作试跑',
  '模型排队',
  '回收独立工作区',
  '工作区回收待确认',
  '试跑仅预览协作结果，正式办理需人工复核',
  '首字等待',
  '模型生成',
  '隔离检查与 DSH 初始化',
  '隔离检查与 Codex 初始化',
])

// Keep this allowlist separate from the internal Run. In particular, checkResult,
// verification, hashes, environment secrets and arbitrary failure strings never
// become searchable just because a business module adds another field to Run.
export function projectRun(r: Run, operator: boolean): Run {
  const lease = r.isolation
  const run: Run = {
    id: r.id,
    at: r.at,
    user: r.user,
    by: r.by,
    agentId: r.agentId,
    agent: r.agent,
    v: r.v,
    rev: r.rev,
    model: r.model,
    modelId: r.modelId,
    inputTokens: r.inputTokens,
    outputTokens: r.outputTokens,
    cost: r.cost,
    estimated: r.estimated,
    trace: r.trace,
    parent: r.parent,
    job: r.job,
    staffCase: r.staffCase,
    commissionedBy: r.commissionedBy,
    telemetryId: r.telemetryId,
    steps: r.steps?.map((s) => ({
      ms: s.ms,
      label: stages.has(s.label)
        ? s.label
        : s.label.startsWith('MCP')
          ? 'MCP 调用'
          : s.label.startsWith('协作')
            ? 'Agent 协作'
            : '执行步骤',
    })),
    skills: r.skills.map((_, i) => 'Skill ' + (i + 1)),
    mcp: r.mcp.map((_, i) => '调用 ' + (i + 1)),
    ms: r.ms,
    tokens: r.tokens,
    status: r.status,
    calls: r.calls,
    rating: r.rating,
    checkId: r.checkId,
    checkRev: r.checkRev,
    passed: r.passed,
    error: r.error ? logStatuses[outcome(r.error)] : undefined,
  }
  if (lease)
    run.isolation = {
      state: lease.state,
      worker: logRef(lease.worker),
      engine: lease.engine,
      engineVersion: logRef(lease.engineVersion),
      ...(lease.protocol !== undefined ? { protocol: lease.protocol } : {}),
      ...(lease.prewarmed ? { prewarmed: true } : {}),
      environment: logRef(lease.environment),
      rounds: lease.rounds,
      policyChecked: lease.policyChecked,
      revision: lease.revision,
      harnessCompleted: lease.harnessCompleted,
      recovered: lease.recovered,
      ms: lease.ms,
      ...(operator ? { provider: lease.provider } : {}),
    }
  return run
}

// The same projection is used by Store.state, pagination and the old CSV view.
export function auditSource(operator: boolean) {
  return `(SELECT rowid,team,mira_audit_view(body,${operator ? 1 : 0}) AS body FROM audit)`
}

export function records(store: Store, user: string, x: Action) {
  const { team, me } = store.space(user, x.team)
  const runs = x.op === 'runs'
  check(runs || x.op === 'changes', '记录类型不正确')
  allow(!me.digital && (runs || isEditor(me.role)))
  const operator = store.registry.operator(user)
  const table = runs ? 'runs' : auditSource(operator)
  const parameters: (string | number)[] = [team.id]
  const filters = ['team=?']
  if (runs && !canPublish(me.role)) {
    filters.push("json_extract(body,'$.user')=?")
    parameters.push(user)
  }
  if (runs && x.status) {
    check(['running', 'waiting', 'done', 'cancelled', 'error'].includes(x.status))
    filters.push("json_extract(body,'$.status')=?")
    parameters.push(x.status)
  }
  const term = text(x.q || '', 120, 0).toLowerCase()
  if (x.days) {
    const start = new Date()
    start.setDate(start.getDate() - number(x.days, 365) + 1)
    filters.push((runs ? 'at' : "json_extract(body,'$.at')") + ' >= ?')
    parameters.push(start.setHours(0, 0, 0, 0))
  }
  const offset = number(x.offset ?? 0, Number.MAX_SAFE_INTEGER, 0)
  const size = number(x.size ?? 50, 300)
  const anchor =
    x.anchor !== undefined
      ? number(x.anchor, Number.MAX_SAFE_INTEGER, 0)
      : Number(
          store.db.prepare('SELECT max(rowid) AS n FROM ' + table + ' WHERE team=?').get(team.id)?.n || 0,
        )
  filters.push('rowid<=?')
  parameters.push(anchor)
  const where = ' FROM ' + table + ' WHERE ' + filters.join(' AND ')
  const sql = 'SELECT body' + where + ' ORDER BY ' + (runs ? 'at DESC, ' : '') + 'rowid DESC'
  const visible = runVisibility(store, team, me)
  const items: (Run | Audit)[] = []
  let total = 0
  for (const row of store.db.prepare(sql).iterate(...parameters)) {
    let item: Run | Audit
    if (runs) {
      const run: Run = JSON.parse(String(row.body))
      if (!visible(run)) continue
      item = projectRun(run, operator)
    } else item = JSON.parse(String(row.body)) as Audit
    if (term && !JSON.stringify(Object.values(item)).toLowerCase().includes(term)) continue
    if (total++ >= offset && items.length < size) items.push(item)
  }
  // Records.vue requests 300 rows per export page. Audit once at the start
  // and reauthorize each page, including callers using the explicit flag.
  if (!offset && (x.export === true || size === 300))
    auditLog(store, team.id, user, { action: '导出日志', status: 'done', target: x.op, count: total })
  return { items, anchor, total, offset }
}
