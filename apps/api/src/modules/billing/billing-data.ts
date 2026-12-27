import { installBilling } from '../../infrastructure/storage/schema.ts'
import { billingQueries } from './repository.generated.ts'
import type { Connection } from '../../infrastructure/storage/repository.ts'
import type { Workspace } from '../../infrastructure/storage/workspace.ts'
import type { Charge, Decision } from '@mira/domain/billing'
import type { Run, Space } from '@mira/domain/types'
import { uid } from '@mira/runner/guards'

export function initBilling(db: Connection) {
  installBilling(db)
}
type EntryKind = 'limit' | 'grant' | 'rate' | 'rule' | 'alert' | 'baseline' | 'invoice' | 'audit'
export const parseRow = <T>(row: Record<string, unknown>): T => JSON.parse(String(row.body))
export function entries<T>(s: Workspace, t: string, k: EntryKind): T[] {
  return billingQueries(s.db)
    .listBillingEntriesBodyByTeamKind({ team: t, kind: k })
    .map(parseRow<T>)
}
export function entry<T>(s: Workspace, t: string, k: EntryKind, id: string): T | undefined {
  const row = billingQueries(s.db).getBillingEntriesBodyByTeamKindId({ team: t, kind: k, id })
  return row && parseRow<T>(row)
}
export function put<T extends { id: string }>(s: Workspace, t: string, k: EntryKind, v: T) {
  billingQueries(s.db).saveBillingEntries({
    team: t,
    kind: k,
    id: v.id,
    at: Date.now(),
    body: JSON.stringify(v),
  })
}
export function remove(s: Workspace, t: string, k: EntryKind, id: string) {
  billingQueries(s.db).removeBillingEntriesByTeamKindId({ team: t, kind: k, id })
}
export function charge(s: Workspace, t: string, id: string) {
  const row = billingQueries(s.db).getBillingCallsBodyByTeamId({ team: t, id })
  return row && parseRow<Charge>(row)
}
export function saveCharge(s: Workspace, t: string, v: Charge) {
  billingQueries(s.db).saveBillingCalls({
    id: v.id,
    team: t,
    run: v.run,
    root: v.root,
    at: v.at,
    body: JSON.stringify(v),
  })
}
export function charges(s: Workspace, t: string, since = 0, root = '') {
  return billingQueries(s.db)
    .listBillingCallsBodyByTeamRoot({ team: t, at: since, root: root || null })
    .map(parseRow<Charge>)
}
export function running(s: Workspace, t: string) {
  return billingQueries(s.db)
    .listRunsBodyByTeam({ team: t })
    .map(parseRow<Run>)
}
export const todayStart = (d = new Date(Date.now())) => d.setHours(0, 0, 0, 0)
export function monthStart(at = Date.now()) {
  const d = new Date(at)
  return new Date(d.getFullYear(), d.getMonth(), 1).getTime()
}
export function audit(s: Workspace, t: string, v: Omit<Decision, 'at' | 'id'>) {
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
  } as Parameters<Workspace['audit']>[1])
  return event
}
export const rootOf = (r: Run) => r.job || r.trace || r.parent || r.id
export const employeeOf = (t: Space, r: Run) =>
  r.staffCase || t.members.some((m) => m.id === r.user && m.digital) ? r.user : undefined

// For Store.changeConnection: pass the prior and next public connector records.
// Never serialise either object: even the public connector includes its endpoint.
type ModelPrice = { id: string; kind?: string; free?: boolean; inputPrice?: number; outputPrice?: number }
export function recordModelPrice(
  s: Workspace,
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
