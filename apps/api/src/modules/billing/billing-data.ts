import type { DatabaseSync } from 'node:sqlite'
import type { Store } from '../../infrastructure/storage/store.ts'
import type { Charge, Decision } from '@mira/domain/billing'
import type { Run, Space } from '@mira/domain/types'
import { uid } from '@mira/runner/guards'

export function initBilling(db: DatabaseSync) {
  db.exec(`
    CREATE TABLE IF NOT EXISTS billingCalls(id TEXT,team TEXT,run TEXT,root TEXT,at INTEGER,body TEXT NOT NULL,PRIMARY KEY(team,id));
    CREATE INDEX IF NOT EXISTS billing_time ON billingCalls(team,at);
    CREATE INDEX IF NOT EXISTS billing_task ON billingCalls(team,root,at);
    CREATE INDEX IF NOT EXISTS billing_run ON billingCalls(team,run);
    CREATE TABLE IF NOT EXISTS billingEntries(team TEXT,kind TEXT,id TEXT,at INTEGER,body TEXT NOT NULL,PRIMARY KEY(team,kind,id));
    CREATE INDEX IF NOT EXISTS billing_history ON billingEntries(team,kind,at);
  `)
}
type EntryKind = 'limit' | 'grant' | 'rate' | 'rule' | 'alert' | 'baseline' | 'invoice' | 'audit'
export const parseRow = <T>(row: Record<string, unknown>): T => JSON.parse(String(row.body))
export function entries<T>(s: Store, t: string, k: EntryKind): T[] {
  return s.db
    .prepare('SELECT body FROM billingEntries WHERE team=? AND kind=? ORDER BY at DESC,rowid DESC')
    .all(t, k)
    .map(parseRow<T>)
}
export function entry<T>(s: Store, t: string, k: EntryKind, id: string): T | undefined {
  const row = s.db.prepare('SELECT body FROM billingEntries WHERE team=? AND kind=? AND id=?').get(t, k, id)
  return row && parseRow<T>(row)
}
export function put<T extends { id: string }>(s: Store, t: string, k: EntryKind, v: T) {
  s.db
    .prepare(
      'INSERT INTO billingEntries(team,kind,id,at,body) VALUES(?,?,?,?,?) ON CONFLICT(team,kind,id) DO UPDATE SET at=excluded.at,body=excluded.body',
    )
    .run(t, k, v.id, Date.now(), JSON.stringify(v))
}
export function remove(s: Store, t: string, k: EntryKind, id: string) {
  s.db.prepare('DELETE FROM billingEntries WHERE team=? AND kind=? AND id=?').run(t, k, id)
}
export function charge(s: Store, t: string, id: string) {
  const row = s.db.prepare('SELECT body FROM billingCalls WHERE team=? AND id=?').get(t, id)
  return row && parseRow<Charge>(row)
}
export function saveCharge(s: Store, t: string, v: Charge) {
  s.db
    .prepare(
      'INSERT INTO billingCalls(id,team,run,root,at,body) VALUES(?,?,?,?,?,?) ON CONFLICT(team,id) DO UPDATE SET at=excluded.at,body=excluded.body',
    )
    .run(v.id, t, v.run, v.root, v.at, JSON.stringify(v))
}
export function charges(s: Store, t: string, since = 0, root = '') {
  return s.db
    .prepare(
      'SELECT body FROM billingCalls WHERE team=? AND (at>=?' +
        (root ? ' OR root=?' : '') +
        ') ORDER BY at DESC,rowid DESC',
    )
    .all(t, since, ...(root ? [root] : []))
    .map(parseRow<Charge>)
}
export function running(s: Store, t: string) {
  return s.db
    .prepare("SELECT body FROM runs WHERE team=? AND json_extract(body,'$.status')='running'")
    .all(t)
    .map(parseRow<Run>)
}
export const todayStart = (d = new Date(Date.now())) => d.setHours(0, 0, 0, 0)
export function monthStart(at = Date.now()) {
  const d = new Date(at)
  return new Date(d.getFullYear(), d.getMonth(), 1).getTime()
}
export function audit(s: Store, t: string, v: Omit<Decision, 'at' | 'id'>) {
  const event = { ...v, id: uid(), at: Date.now() }
  put(s, t, 'audit', event)
  // The general change feed is more widely visible than a cost decision.
  // Keep only a reference there. Billing rechecks ledger access on every lookup.
  s.audit(t, {
    id: event.id,
    at: event.at,
    by: '运营中心',
    action: event.action,
    target: event.id,
    detail: '用量与预算 · ' + event.id,
  } as Parameters<Store['audit']>[1])
  return event
}
export const rootOf = (r: Run) => r.job || r.trace || r.parent || r.id
export const employeeOf = (t: Space, r: Run) =>
  r.staffCase || t.members.some((m) => m.id === r.user && m.digital) ? r.user : undefined

// For Store.changeConnection: pass the prior and next public connector records.
// Never serialise either object: even the public connector includes its endpoint.
type ModelPrice = { id: string; kind?: string; free?: boolean; inputPrice?: number; outputPrice?: number }
export function recordModelPrice(
  s: Store,
  t: string,
  actorId: string,
  before: ModelPrice | undefined,
  after: ModelPrice | undefined,
  reason?: string,
) {
  const m = after || before
  if (!m || (m.kind && !['chat', 'responses'].includes(m.kind))) return
  const price = (v?: ModelPrice) =>
    v && { free: v.free === true, inputPrice: v.inputPrice, outputPrice: v.outputPrice }
  const prev = price(before),
    next = price(after)
  if (JSON.stringify(prev) === JSON.stringify(next)) return
  const explanation =
    typeof reason === 'string' &&
    reason.trim().length <= 120 &&
    !/(?:https?:|bearer|authorization|cookie|sk-|key|token|密码|凭据|令牌|密钥)/i.test(reason)
      ? reason.trim()
      : ''
  return audit(s, t, {
    action: '变更模型单价',
    target: m.id,
    by: actorId,
    before: prev,
    after: next,
    reason: explanation || (!before ? '登记模型连接' : !after ? '移除模型连接' : '更新模型计费配置'),
  })
}
