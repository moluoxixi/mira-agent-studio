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
import type { Store } from '../../infrastructure/storage/store.ts'
import { check, digest, fingerprint, number, required, text, uid } from '../../domain/core.ts'
import { activeGateway, gatewayMode, protectedLog, ranks } from './logs-safe.ts'
import { auditLog } from './logs-data.ts'

const day = 86_400_000
const hashList = (rows: { id: string; hash: string }[]) => fingerprint(rows.map((v) => [v.id, v.hash]))
function current(store: Store, team: string, kind: LogKind): LogPolicy {
  const row = store.db.prepare('SELECT body FROM logPolicies WHERE team=? AND kind=?').get(team, kind)
  return row ? JSON.parse(String(row.body)) : { kind, days: 90, mode: 'archive', level: 'info', version: 0 }
}
export function logSettings(store: Store, team: string): LogSettings {
  return {
    policies: (Object.keys(logKinds) as LogKind[]).map((k) => current(store, team, k)),
    batches: store.db
      .prepare(
        `SELECT body FROM logBatches WHERE team=? AND coalesce(json_extract(body,'$.gatewayMode'),?)=?
      ORDER BY at DESC,rowid DESC LIMIT 100`,
      )
      .all(team, gatewayMode(team), gatewayMode(team))
      .map((r) => JSON.parse(String(r.body))),
  }
}
function plan(store: Store, team: string, user: string, x: Action) {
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
  const records = store.db
    .prepare(
      `SELECT id,at,hash,body,batch FROM logEvents WHERE team=? AND kind=? AND at BETWEEN ? AND ?
     AND body IS NOT NULL AND (?<>'keep' OR batch IS NULL) ORDER BY id`,
    )
    .all(team, p.kind, range.from!, end, policy.mode)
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

export function previewLogs(store: Store, team: string, user: string, x: Action) {
  return plan(store, team, user, x).preview
}

function verify(store: Store, team: string, batch: LogBatch) {
  const data = store.db
    .prepare('SELECT id,body FROM logArchive WHERE team=? AND batch=? ORDER BY id')
    .all(team, batch.id)
  const actual = data.length
  const hash = hashList(data.map((r) => ({ id: String(r.id), hash: digest(String(r.body)) })))
  const failure: LogBatch['failure'] =
    actual !== batch.expected ? 'missing' : hash !== batch.hash ? 'content' : undefined
  return { actual, failure }
}
function readBatch(store: Store, team: string, id: string): LogBatch {
  const row = required(
    store.db.prepare('SELECT body FROM logBatches WHERE team=? AND id=?').get(team, text(id)),
    '归档批次不可用',
  )
  const batch: LogBatch = JSON.parse(String(row.body))
  check(!batch.gatewayMode || batch.gatewayMode === gatewayMode(team), '归档批次不可用', 404)
  return batch
}
export function verifyLogs(store: Store, team: string, user: string, x: Action) {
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

export function applyLogs(store: Store, team: string, user: string, x: Action) {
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
    db.prepare(
      `INSERT INTO logPolicies VALUES(?,?,?,?) ON CONFLICT(team,kind)
      DO UPDATE SET level=excluded.level,body=excluded.body`,
    ).run(team, p.kind, ranks[p.level], JSON.stringify(p))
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
  db.exec('SAVEPOINT log_archive')
  try {
    // Always verify the online source first. Never bless a corrupted row just
    // because the destination copied it faithfully.
    if (rows.some((r) => digest(r.body) !== r.hash)) batch.failure = 'content'
    else if (p.mode !== 'delete') {
      const copy = db.prepare('INSERT INTO logArchive(team,batch,id,body) VALUES(?,?,?,?)')
      for (const r of rows) copy.run(team, batch.id, r.id, r.body)
      Object.assign(batch, verify(store, team, batch))
    }
    if (!batch.failure) {
      const update = db.prepare(`UPDATE logEvents SET batch=coalesce(?,batch),body=CASE WHEN ? THEN body END
        WHERE team=? AND id=? AND hash=? AND body=?`)
      for (const r of rows) {
        const result = update.run(
          p.mode === 'delete' ? null : batch.id,
          Number(p.mode === 'keep'),
          team,
          r.id,
          r.hash,
          r.body,
        )
        check(Number(result.changes) === 1)
      }
      batch.processed = rows.length
    }
  } catch {
    batch.failure = 'storage'
  }
  if (batch.failure) db.exec('ROLLBACK TO log_archive')
  db.exec('RELEASE log_archive')
  db.prepare('INSERT INTO logBatches VALUES(?,?,?,?)').run(team, batch.id, batch.at, JSON.stringify(batch))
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
