import type { Store } from '../../infrastructure/storage/store.ts'
import type { Action, Space } from '@mira/domain/types'
import type { Member } from '@mira/contracts/identity'
import type { Alert, Charge, Decision, Balance, Volume } from '@mira/domain/billing'
import {
  logKinds,
  logStatuses,
  logStatusText,
  logComponents,
  logPath,
  type LogSignal,
  type LogFilter,
  type LogPage,
  type LogRow,
} from '@mira/domain/logs'
import { allow, check, required, text, number, digest } from '../../domain/core.ts'
import { auditLog, syncLogs, currentGaps } from './logs-data.ts'
import { logAccess } from './logs-access.ts'
import { libraryScope } from '../knowledge/public.ts'
import { activeGateway, logRef, failureStatuses, eventKey } from './logs-safe.ts'
import { applyLogs, logSettings, previewLogs, verifyLogs } from './logs-retention.ts'

function parseFilters(input: Action): LogFilter {
  const x = input.filter || input
  const f: LogFilter = {}
  for (const tag of [
    'q',
    'id',
    'person',
    'staff',
    'agent',
    'model',
    'library',
    'tool',
    'source',
    'exception',
    'batch',
  ] as const)
    if (x[tag]) f[tag] = text(x[tag], 180)
  if (x.kind) {
    check(typeof x.kind === 'string' && Object.hasOwn(logKinds, x.kind), '请选择日志类别')
    f.kind = x.kind
  }
  if (x.status) {
    check(typeof x.status === 'string' && Object.hasOwn(logStatuses, x.status), '请选择日志状态')
    f.status = x.status
  }
  if (x.scope) {
    check(['all', 'online', 'archive'].includes(x.scope), '请选择查询范围')
    f.scope = x.scope
  }
  if (x.from != null) f.from = number(x.from, Number.MAX_SAFE_INTEGER, 0)
  if (x.to != null) f.to = number(x.to, Number.MAX_SAFE_INTEGER, 0)
  check((f.from || 0) <= (f.to ?? Number.MAX_SAFE_INTEGER), '开始时间不能晚于结束时间')
  return f
}

function eventRows(store: Store, team: string, f: LogFilter, anchor: number, exact?: string) {
  const parameters: (string | number)[] = [team, anchor, f.from || 0, f.to ?? Number.MAX_SAFE_INTEGER]
  const where = [
    'e.team=?',
    'e.rowid<=?',
    'e.at BETWEEN ? AND ?',
    '(e.body IS NOT NULL OR e.batch IS NOT NULL)',
  ]
  if (f.kind) {
    where.push('e.kind=?')
    parameters.push(f.kind)
  }
  if (exact) {
    where.push('e.id=?')
    parameters.push(exact)
  }
  if (f.scope === 'online') where.push('e.body IS NOT NULL')
  if (f.scope === 'archive') where.push('e.batch IS NOT NULL')
  // A kept online copy may later be archived in a second batch. Old batch
  // links must continue to address the actual copy that was verified then.
  if (f.batch) {
    where.push('a.batch=?')
    parameters.push(f.batch)
  }
  const rows: LogRow[] = []
  const query = store.db
    .prepare(`SELECT e.id,e.body,coalesce(a.batch,e.batch) AS batch,e.hash,a.body AS cold FROM logEvents e
    LEFT JOIN logArchive a ON e.team=a.team AND e.id=a.id ${f.batch ? '' : 'AND e.batch=a.batch'}
    WHERE ${where.join(' AND ')} ORDER BY e.at DESC,e.rowid DESC`)
  for (const r of query.iterate(...parameters)) {
    const archived = f.scope === 'archive' || !r.body
    const data = archived ? r.cold : r.body
    check(
      typeof data === 'string' && digest(data) === r.hash,
      '日志校验失败，已暂停读取该范围，请联系管理员复核归档',
    )
    const e: LogRow = JSON.parse(data)
    check(e.team === team && e.id === r.id, '日志范围不一致，已暂停读取')
    if (!activeGateway(team, e)) continue
    if (r.batch) e.batch = String(r.batch)
    if (archived) e.archived = true
    rows.push(e)
  }
  if (f.scope !== 'archive' && !f.batch && (!f.kind || f.kind === 'system')) {
    const gaps = currentGaps(store, team).filter(
      (g) => (!exact || g.id === exact) && g.at >= (f.from || 0) && g.at <= (f.to ?? Number.MAX_SAFE_INTEGER),
    )
    if (gaps.length) rows.push(...gaps)
    if (gaps.length) rows.sort((a, b) => b.at - a.at)
  }
  return rows
}

function refs(e: LogRow) {
  return [
    e.id,
    e.root,
    e.parent,
    e.job,
    e.run,
    e.step,
    e.call,
    e.trace,
    e.telemetryId,
    e.caseId,
    e.operation,
    e.approval,
    e.receipt,
    e.remote,
    e.delegation,
    e.enterprise,
    e.application,
    e.businessEvent,
    e.plan,
    e.target,
    e.corrects,
    e.policy,
    ...(e.evidence || []),
  ]
}
function matches(e: LogRow, f: LogFilter) {
  if (f.id && !refs(e).includes(f.id)) return false
  if (f.person && ![e.actor, e.owner, e.approver, e.dispatcher, e.receiver].includes(f.person)) return false
  if (f.staff && e.staffCode !== f.staff && e.staff !== f.staff) return false
  if (f.agent && e.agent !== f.agent && e.parentAgent !== f.agent) return false
  if (f.exception && e.status !== f.exception && e.code !== f.exception) return false
  for (const k of ['model', 'library', 'tool', 'source', 'status'] as const)
    if (f[k] && f[k] !== e[k]) return false
  if (f.q) {
    const term = f.q.toLowerCase()
    const terms = [
      ...refs(e),
      e.agent,
      e.actor,
      e.staff,
      e.staffCode,
      e.owner,
      e.approver,
      e.receiver,
      e.dispatcher,
      e.model,
      e.tool,
      e.service,
      e.library,
      e.doc,
      e.source,
      e.action,
      e.code,
      e.status,
      logStatuses[e.status],
      logStatusText(e),
      logComponents[e.source],
      logKinds[e.kind],
    ]
    if (!terms.some((v) => v?.toLowerCase().includes(term))) return false
  }
  return true
}

// The ledger remains authoritative, even for archived events. Reconciliation
// changes what the next read displays without copying balances into the log.
function volume(v?: Volume) {
  return { calls: Number(v?.calls) || 0, cost: Number(v?.cost) || 0, tokens: Number(v?.tokens) || 0 }
}
function billingProjection(store: Store, team: string, me: Member) {
  const present = store.db
    .prepare("SELECT name FROM sqlite_master WHERE type='table' AND name='billingCalls'")
    .get()
  const call = present && store.db.prepare('SELECT body FROM billingCalls WHERE team=? AND id=?')
  const audit =
    present && store.db.prepare("SELECT body FROM billingEntries WHERE team=? AND kind='audit' AND id=?")
  return (e: LogRow) => {
    if (e.kind === 'audit' && e.source === 'billing' && me.role === 'owner' && audit) {
      const r = audit.get(team, e.id)
      const d: Decision | undefined = r ? JSON.parse(String(r.body)) : undefined
      if (Array.isArray(d?.before))
        e.rules = (d.before as Balance[])
          .filter((b) => b && typeof b.id === 'string')
          .map((b) => ({
            id: logRef(b.id)!,
            ...volume(b),
            rpm: Number(b.rpm) || 0,
            concurrent: Number(b.concurrent) || 0,
            used: volume(b.used),
            held: volume(b.held),
            extra: volume(b.extra),
            reset: Number(b.reset) || undefined,
            grants: Array.isArray(b.grants) ? b.grants.map(logRef).filter((v): v is string => !!v) : [],
          }))
    }
    if (e.call && e.kind !== 'audit' && call) {
      const row = call.get(team, e.call)
      const c: Charge | undefined = row ? JSON.parse(String(row.body)) : undefined
      if (
        c &&
        c.status !== 'reserved' &&
        c.status !== 'void' &&
        (!e.run || c.run === e.run) &&
        (!c.staffCase || c.staffCase === e.caseId) &&
        (me.id === c.user || (me.role === 'owner' && e.lane !== 'personal'))
      ) {
        e.usage = {
          input: c.input,
          output: c.output,
          amount: c.amount,
          estimated: !!c.estimated && !c.receipt,
          pending: !!c.pending,
        }
        if (c.receipt) e.receipt = logRef(c.receipt)
      }
    }
    return e
  }
}

function search(store: Store, team: Space, me: Member, x: Action, exact?: string): LogPage {
  const f = parseFilters(x)
  const anchor =
    x.anchor != null
      ? number(x.anchor, Number.MAX_SAFE_INTEGER, 0)
      : Number(store.db.prepare('SELECT max(rowid) AS n FROM logEvents WHERE team=?').get(team.id)?.n || 0)
  const access = logAccess(store, team, me)
  const project = billingProjection(store, team.id, me)
  const rows: LogRow[] = []
  for (const value of eventRows(store, team.id, f, anchor, exact)) {
    if (f.id && !refs(value).includes(f.id)) continue
    const e = access.project(value)
    if (e && matches(e, f)) rows.push(e)
  }
  if (x.op === 'timeline') rows.reverse()
  const calls = new Set<string>(),
    answers = new Set<string>()
  let failures = 0,
    archived = 0
  for (const row of rows) {
    if (row.kind === 'model' && row.call) {
      calls.add(row.call)
      if (row.purpose === 'answer') answers.add(row.call)
    }
    if (failureStatuses.has(row.status)) failures++
    if (row.archived) archived++
  }
  const exporting = x.op === 'export'
  const offset = exporting ? 0 : number(x.offset ?? 0, Number.MAX_SAFE_INTEGER, 0)
  const size = exporting ? rows.length : number(x.size ?? 40, 300)
  const items = rows.slice(offset, offset + size).map(project)
  if (exporting)
    auditLog(store, team.id, me.id, {
      action: '导出日志',
      status: 'done',
      target: f.kind || 'all',
      count: rows.length,
    })
  if (archived || f.scope === 'archive')
    auditLog(store, team.id, me.id, {
      action: '回查归档',
      status: 'done',
      target: f.batch || f.kind || 'all',
      count: archived,
    })
  return {
    items,
    offset,
    total: rows.length,
    calls: calls.size,
    answers: answers.size,
    failures,
    archived,
    anchor,
  }
}

function execute(store: Store, user: string, x: Action) {
  const { team, me } = store.space(user, text(x.team))
  allow(!me.digital)
  const manage = me.role === 'owner'
  if (['settings', 'preview', 'apply', 'verify', 'correct', 'signals'].includes(x.op))
    allow(manage, '仅团队管理员可以管理日志和查看告警来源')
  if (x.op === 'access') {
    // Open dialogs pause the workspace refresh. Check the stored reference
    // without returning its contents or recording a new detail read each tick.
    const [row] = eventRows(store, team.id, {}, Number.MAX_SAFE_INTEGER, text(x.id, 160))
    return { allowed: !!row && logAccess(store, team, me).readable(row) }
  }
  syncLogs(store, team)
  switch (x.op) {
    case 'settings':
      return logSettings(store, team.id)
    case 'preview':
      return previewLogs(store, team.id, user, x)
    case 'apply':
      return applyLogs(store, team.id, user, x)
    case 'verify':
      return verifyLogs(store, team.id, user, x)
    case 'signals':
      return logSignals(
        store,
        team.id,
        x.since == null ? undefined : number(x.since, Number.MAX_SAFE_INTEGER, 0),
      )
    case 'timeline':
    case 'list':
    case 'export':
      return search(store, team, me, x)
    case 'detail':
    case 'source':
    case 'correct': {
      const id = text(x.id, 160)
      const found = search(
        store,
        team,
        me,
        { ...x, op: 'list', filter: x.filter || {}, size: 1, offset: 0 },
        id,
      )
      const e = required(
        found.items.find((v) => v.id === id),
        '未找到可访问的日志',
      )
      if (x.op === 'source') {
        const service = required(
          team.services.find((s) => s.id === e.library),
          '来源已不可用',
        )
        const docs = libraryScope(team, service, [user], 'read')
        allow(e.doc && (!docs || docs.includes(e.doc)), '没有该文档的原文权限')
        auditLog(store, team.id, user, {
          action: '访问资料',
          status: 'allowed',
          target: e.id,
          library: e.library,
          doc: e.doc,
          docVersion: e.docVersion,
          caseId: e.caseId,
        })
        return { library: e.library, doc: e.doc, version: e.docVersion }
      }
      if (x.op === 'correct') {
        check(e.kind === 'audit' && !e.corrects, '仅能为原始审计记录追加更正')
        check(['done', 'error', 'rejected', 'uncertain', 'partial'].includes(x.status), '请选择更正后的结论')
        return {
          id: auditLog(store, team.id, user, {
            action: '更正记录',
            corrects: e.id,
            target: e.id,
            status: x.status,
            root: e.root,
            job: e.job,
            operation: e.operation,
            caseId: e.caseId,
            staff: e.staff,
            lane: e.lane,
            decision: x.status,
            library: e.library,
            doc: e.doc,
            docVersion: e.docVersion,
            gatewayMode: e.gatewayMode,
          }),
        }
      }
      if (manage && store.db.prepare("SELECT 1 FROM sqlite_master WHERE name='billingEntries'").get()) {
        const alerts = store.db
          .prepare(
            `SELECT body FROM billingEntries WHERE team=? AND kind='alert' AND
          (json_extract(body,'$.event')=? OR id=?) ORDER BY rowid DESC`,
          )
          .all(team.id, e.id, e.source === 'billing' ? e.target || '' : '')
        if (alerts.length)
          e.alerts = alerts.map((row) => {
            const a: Alert = JSON.parse(String(row.body))
            return {
              id: logRef(a.id)!,
              owner: logRef(a.owner)!,
              at: a.at,
              ack: a.ack,
              by: logRef(a.by),
              claimed: a.claimed,
              transferred: a.transferred,
              transferredBy: logRef(a.transferredBy),
              resolved: a.resolved,
              resolvedBy: logRef(a.resolvedBy),
              recovered: a.recovered,
            }
          })
      }
      auditLog(store, team.id, user, {
        action: '查看日志',
        status: 'done',
        target: e.id,
        caseId: e.caseId,
        staff: e.staff,
        lane: e.lane,
        library: e.library,
        doc: e.doc,
        docVersion: e.docVersion,
        gatewayMode: e.gatewayMode,
      })
      return e
    }
    default:
      check(false, '不支持的日志操作')
  }
}

export function logsApi(store: Store, user: string, x: Action) {
  return store.db.isTransaction ? execute(store, user, x) : store.atomic(() => execute(store, user, x))
}

/** Service-only signal feed. No rule, alert state or notification is owned here. */
export function logSignals(store: Store, teamId: string, since = Date.now() - 3600000): LogSignal[] {
  const row = store.db.prepare('SELECT body FROM spaces WHERE id=?').get(teamId)
  if (!row) return []
  const team: Space = JSON.parse(String(row.body))
  syncLogs(store, team)
  const now = Date.now(),
    groups = new Map<string, LogSignal>(),
    totals = new Map<string, number>()
  const restored = new Map<string, number>()
  const latestRecovery = new Map<string, number>()
  const serviceRecovery = new Map<string, number>()
  const rows = eventRows(store, teamId, { from: since, to: now }, Number.MAX_SAFE_INTEGER)
  // An ongoing incident still matters when it started before the rule window.
  rows.push(...currentGaps(store, teamId).filter((e) => e.at < since))
  const originalSources = new Map(rows.map((e) => [e.id, e.source]))
  for (const e of rows) {
    if (e.caseId || e.staff || e.lane === 'personal' || e.kind === 'audit') continue
    if (e.kind === 'system' && e.target && originalSources.get(e.target) === e.source) continue
    if (e.status === 'recovered' || e.status === 'done') {
      restored.set(e.source, e.at)
      if (!latestRecovery.has(e.source)) latestRecovery.set(e.source, e.at)
      // A single good sample breaks a streak. The failure-rate rule
      // continues to use all samples until an explicit recovery.
      if (e.status === 'recovered' && !serviceRecovery.has(e.source)) serviceRecovery.set(e.source, e.at)
      if (e.status === 'done') totals.set(e.source, (totals.get(e.source) || 0) + 1)
      continue
    }
    if (!failureStatuses.has(e.status)) continue
    const types: LogSignal['type'][] = e.status === 'gap' ? ['collection'] : ['failure']
    if (e.status === 'timeout' || e.status === 'unavailable') types.push(e.status)
    if (e.status !== 'gap') totals.set(e.source, (totals.get(e.source) || 0) + 1)
    for (const type of types) {
      const key = eventKey(teamId, e.source, type, type === 'collection' ? e.id : '')
      const n = type === 'collection' ? e.dropped || 1 : 1
      const current = groups.get(key)
      if (current) {
        current.count += n
        current.from = Math.min(current.from, e.at)
      } else
        groups.set(key, {
          id: key,
          team: teamId,
          type,
          source: e.source,
          from: e.at,
          to: now,
          count: n,
          total: 0,
          rate: 0,
          event: e.id,
          href: '#' + logPath(e.id, teamId),
          recoveredAt:
            e.recoveredAt ||
            (type === 'failure'
              ? serviceRecovery.get(e.source)
              : type !== 'collection'
                ? restored.get(e.source)
                : undefined),
        })
      // Rows are newest first. Preserve the whole window for failure rates,
      // while service availability uses only the current uninterrupted streak.
      if ((type === 'timeout' || type === 'unavailable') && !restored.has(e.source)) {
        const item = groups.get(key)!
        item.consecutive = (item.consecutive || 0) + n
        item.consecutiveFrom = e.at
      }
    }
  }
  for (const item of groups.values()) {
    item.total = item.type === 'collection' ? item.count : totals.get(item.source) || item.count
    item.rate = item.count / item.total
    if (item.type !== 'collection')
      item.lastRecovery = (item.type === 'failure' ? serviceRecovery : latestRecovery).get(item.source)
  }
  return [...groups.values()]
}
