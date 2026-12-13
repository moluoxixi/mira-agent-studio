import { isEditor, canPublish, type Run, type Audit, type Action } from '../shared/types.ts'
import type { Store } from './store.ts'
import { allow, number, text, check } from './core.ts'

export function projectRun({ hash, checkStamp, ...run }: Run, operator: boolean): Run {
  if (run.isolation && !operator) {
    const { provider, image, ...status } = run.isolation
    run.isolation = status
  }
  return run
}

// Apply the same view to history, search, counts and CSV export. Keep the original audit intact.
export function auditSource(operator: boolean) {
  if (operator) return 'audit'
  const detail = ['docker', 'opensandbox', 'default'].reduce(
    (sql, provider) => `replace(${sql}, ' · ${provider} · ', ' · ')`,
    "json_extract(body,'$.detail')",
  )
  return `(SELECT rowid, team, CASE WHEN json_extract(body,'$.action') IN ('验证并启用环境','停用环境')
          THEN json_set(body, '$.detail', ${detail}) ELSE body END AS body FROM audit)`
}

// The dashboard is intentionally bounded. Search and export use stable row IDs
// so new activity cannot push entries across pages while someone reads a report.
export function records(store: Store, user: string, x: Action) {
  const { team, me } = store.space(user, x.team)
  const runs = x.op === 'runs'
  check(runs || x.op === 'changes', '记录类型不正确')
  allow(runs || isEditor(me.role))
  const operator = store.registry.operator(user)
  const table = runs ? 'runs' : auditSource(operator)
  const parameters: (string | number)[] = [team.id]
  const filters = ['team=?']
  const fields = runs
    ? [
        'agent',
        'by',
        'model',
        'id',
        'trace',
        'job',
        'staffCase',
        'commissionedBy',
        'parent',
        'user',
        'agentId',
        'error',
        'mcp',
        'skills',
        ...(operator ? ['isolation.provider'] : []),
        'isolation.worker',
        'isolation.state',
        'telemetryId',
      ]
    : ['by', 'target', 'detail', 'action']
  if (runs && !canPublish(me.role)) {
    filters.push("json_extract(body,'$.user')=?")
    parameters.push(user)
  }
  if (runs && x.status) {
    check(['running', 'waiting', 'done', 'cancelled', 'error'].includes(x.status))
    filters.push("json_extract(body,'$.status')=?")
    parameters.push(x.status)
  }
  const term = text(x.q || '', 120, 0)
  if (term) {
    const haystack = fields.map((f) => "coalesce(json_extract(body,'$." + f + "'),'')").join("||' '||")
    filters.push('instr(lower(' + haystack + '),lower(?))>0')
    parameters.push(term)
  }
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
  const total = Number(store.db.prepare('SELECT count(*) AS n' + where).get(...parameters)?.n)
  const sql = 'SELECT body' + where + ' ORDER BY ' + (runs ? 'at DESC, ' : '') + 'rowid DESC LIMIT ? OFFSET ?'
  const items = store.db
    .prepare(sql)
    .all(...parameters, size, offset)
    .map((row) => {
      if (!runs) return JSON.parse(String(row.body)) as Audit
      return projectRun(JSON.parse(String(row.body)), operator)
    })
  return { items, anchor, total, offset }
}
