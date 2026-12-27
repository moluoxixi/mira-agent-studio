import { logsQueries } from './repository.generated.ts'
import { releaseLogArchive, rollbackLogArchive, saveLogArchive } from '../../infrastructure/storage/schema.ts'
import {
  logKinds,
  logModes,
  logLevels,
  type LogBatch,
  type LogKind,
  type LogPolicy,
  type LogRange,
  type LogPreview,
  type LogSettings,
  type LogEvent,
} from '@mira/domain/logs'
import type { Action } from '@mira/domain/types'
import type { Workspace } from '../../infrastructure/storage/workspace.ts'
import { check, digest, fingerprint, number, required, text, uid } from '../../domain/core.ts'
import { activeGateway, gatewayMode, protectedLog, ranks } from './logs-safe.ts'
import { auditLog } from './logs-data.ts'

const day = 86_400_000
const hashList = (rows: { id: string; hash: string }[]) => fingerprint(rows.map((v) => [v.id, v.hash]))
function current(store: Workspace, team: string, kind: LogKind): LogPolicy {
  const row = logsQueries(store.db).getLogPoliciesBodyByTeamKind({ team, kind })
  return row ? JSON.parse(String(row.body)) : { kind, days: 90, mode: 'archive', level: 'info', version: 0 }
}
export function logSettings(store: Workspace, team: string): LogSettings {
  return {
    policies: (Object.keys(logKinds) as LogKind[]).map((k) => current(store, team, k)),
    batches: logsQueries(store.db)
      .listLogBatchesBodyByTeam({ team, mode: gatewayMode(team), modeAlternative: gatewayMode(team) })
      .map((r) => JSON.parse(String(r.body))),
  }
}
function plan(store: Workspace, team: string, user: string, x: Action) {
  const p = x.policy as LogPolicy
  check(
    p &&
      typeof p.kind === 'string' &&
      Object.hasOwn(logKinds, p.kind) &&
      typeof p.level === 'string' &&
      Object.hasOwn(logLevels, p.level) &&
      typeof p.mode === 'string' &&
      Object.hasOwn(logModes, p.mode),
    '请选择日志类型、采集级别和到期方式',
  )
  const saved = current(store, team, p.kind)
  check(saved.version === p.version, '策略已更新，请刷新并重新预览', 409)
  const policy: LogPolicy = {
    kind: p.kind,
    days: number(p.days, 3650),
    level: p.level,
    mode: p.mode,
    version: p.version,
  }
  const now = Date.now()
  const cutoff = x.cutoff === undefined ? now : number(x.cutoff, now, 0)
  check(now - cutoff <= 600000, '预览已过期，请重新预览', 409)
  const range: LogRange = {
    from: number(x.range?.from ?? 0, Number.MAX_SAFE_INTEGER, 0),
    to: number(x.range?.to ?? Number.MAX_SAFE_INTEGER, Number.MAX_SAFE_INTEGER, 0),
  }
  check(range.from! <= range.to!, '开始时间不能晚于结束时间')
  const end = Math.min(cutoff - policy.days * day, range.to!)
  const records = logsQueries(store.db).listLogEventsByTeamKindBody({
    team,
    kind: p.kind,
    fromAt: range.from!,
    end,
    mode: policy.mode,
  })
  const result = records
    .map((r) => ({ record: r, event: JSON.parse(String(r.body)) as LogEvent }))
    .filter((r) => activeGateway(team, r.event))
  const mode: LogBatch['gatewayMode'] = result.some(
    (r) => r.event.gatewayMode || r.event.source === 'gateway',
  )
    ? gatewayMode(team)
    : undefined
  const rows = result
    .filter((r) => policy.mode !== 'delete' || !protectedLog(r.event))
    .map(({ record: r }) => ({
      id: String(r.id),
      hash: String(r.hash),
      body: String(r.body),
      batch: r.batch,
    }))
  const held = result.length - rows.length
  const hash = hashList(rows)
  const token = fingerprint([team, user, policy, range, cutoff, held, hash, rows.map((r) => r.batch), mode])
  const preview: LogPreview = { token, policy, range, cutoff, count: rows.length, held }
  return { rows, preview, hash, end, saved, mode }
}

export function previewLogs(store: Workspace, team: string, user: string, x: Action) {
  return plan(store, team, user, x).preview
}

function verify(store: Workspace, team: string, batch: LogBatch) {
  const data = logsQueries(store.db).listLogArchiveIdBodyByTeamBatch({ team, batch: batch.id })
  const actual = data.length
  const hash = hashList(data.map((r) => ({ id: String(r.id), hash: digest(String(r.body)) })))
  const failure: LogBatch['failure'] =
    actual !== batch.expected ? 'missing' : hash !== batch.hash ? 'content' : undefined
  return { actual, failure }
}
function readBatch(store: Workspace, team: string, id: string): LogBatch {
  const row = required(
    logsQueries(store.db).getLogBatchesBodyByTeamId({ team, id: text(id) }),
    '归档批次不可用',
  )
  const batch: LogBatch = JSON.parse(String(row.body))
  check(!batch.gatewayMode || batch.gatewayMode === gatewayMode(team), '归档批次不可用', 404)
  return batch
}
export function verifyLogs(store: Workspace, team: string, user: string, x: Action) {
  const b = readBatch(store, team, x.batch)
  check(b.mode !== 'delete' && !b.failure, '该批次没有可复核的归档')
  const result = verify(store, team, b)
  auditLog(store, team, user, {
    action: '校验归档',
    target: b.id,
    status: result.failure ? 'error' : 'done',
    code: result.failure,
    count: result.actual,
    gatewayMode: b.gatewayMode,
  })
  return result
}

export function applyLogs(store: Workspace, team: string, user: string, x: Action) {
  const { db } = store
  const { rows, preview, hash, end, saved, mode } = plan(store, team, user, x)
  const { policy: p, range, held, token } = preview
  check(x.token === token, '处理范围或策略已变化，请重新预览', 409)
  if (x.retryOf) {
    const previous = readBatch(store, team, x.retryOf)
    check(previous.failure && previous.kind === p.kind && previous.mode === p.mode, '只能重试同类失败批次')
    check(previous.hash === hash, '原批次的记录范围已变化，请按新批次重新预览', 409)
  }
  const changed = saved.days !== p.days || saved.level !== p.level || saved.mode !== p.mode
  if (changed) {
    p.version++
    logsQueries(db).saveLogPolicies({ team, kind: p.kind, level: ranks[p.level], body: JSON.stringify(p) })
    auditLog(store, team, user, {
      action: '调整保留策略',
      status: 'done',
      target: p.kind,
      policy: p.mode,
      policyVersion: p.version,
      limit: p.days,
      decision: p.level,
      count: rows.length,
    })
  }
  const batch: LogBatch = {
    id: uid(),
    actor: user,
    at: Date.now(),
    kind: p.kind,
    mode: p.mode,
    from: range.from!,
    to: end,
    expected: rows.length,
    actual: 0,
    processed: 0,
    held,
    hash,
    retryOf: x.retryOf,
    gatewayMode: mode,
  }
  saveLogArchive(db)
  try {
    // Always verify the online source first. Never bless a corrupted row just
    // because the destination copied it faithfully.
    if (rows.some((r) => digest(r.body) !== r.hash)) batch.failure = 'content'
    else if (p.mode !== 'delete') {
      const copy = logsQueries(db).addLogArchive
      for (const r of rows) copy({ team, batch: batch.id, id: r.id, body: r.body })
      Object.assign(batch, verify(store, team, batch))
    }
    if (!batch.failure) {
      const update = logsQueries(db).updateLogEventsBatchBodyByTeamIdHash
      for (const r of rows) {
        const result = update({
          batch: p.mode === 'delete' ? null : batch.id,
          keep: Number(p.mode === 'keep'),
          team,
          id: r.id,
          hash: r.hash,
          body: r.body,
        })
        check(Number(result.changes) === 1)
      }
      batch.processed = rows.length
    }
  } catch {
    batch.failure = 'storage'
  }
  if (batch.failure) rollbackLogArchive(db)
  releaseLogArchive(db)
  logsQueries(db).addLogBatches({ team, id: batch.id, at: batch.at, body: JSON.stringify(batch) })
  auditLog(store, team, user, {
    action: x.retryOf ? '重试归档' : '处理到期日志',
    status: batch.failure ? 'error' : 'done',
    target: batch.id,
    policy: p.kind,
    policyVersion: p.version,
    code: batch.failure,
    count: batch.processed,
    corrects: x.retryOf,
    decision: p.mode,
    gatewayMode: mode,
  })
  return batch
}
