import { governanceQueries } from './repository.generated.ts'
import type { Action, Space } from '@mira/domain/types'
import type { Member } from '@mira/contracts/identity'
import { skillRight } from '@mira/domain/skill-access'
import { incidentScopes, type IncidentScope, type IncidentTarget } from '@mira/domain/incident'
import { allow, check, credential, fingerprint, required, text } from '../../domain/core.ts'
import { saveBusinessSettings } from '../operation-policy/public.ts'
import {
  getSpace,
  gatewayEvent,
  grantSummary,
  receipts,
  saveReceipt,
  saveSpace,
  gatewayTableKey,
} from '../gateway/public.ts'
import { beginImpact } from './impact.ts'
import { handling, record, type Hold, type Incident } from './incident-data.ts'
import type { Workspace } from '../../infrastructure/storage/workspace.ts'

export const safeLabel = (s: string | undefined, fallback: string) =>
  s && !credential.test(s) && !/[\r\n]|:\/\/|bearer|secret|token|password|api[ _-]?key|^sk-/i.test(s)
    ? s.slice(0, 80)
    : fallback
export function nameOf(t: Space, id?: string) {
  if (id === 'system') return '系统'
  if (id === 'drill') return '模拟复核人'
  return safeLabel(t.members.find((m) => m.id === id && !m.digital)?.name, '原负责人')
}
const boundary = (team: string, kind: IncidentScope) =>
  kind === 'application' ? gatewayTableKey(team) : team
const isSame = (a: Pick<Hold, 'kind' | 'key'>, b: { kind: string; key: string }) =>
  a.kind === b.kind && a.key === b.key
export function targets(store: Workspace, t: Space, me: Member, c: Incident): IncidentTarget[] {
  if (c.drill)
    return (Object.keys(incidentScopes) as IncidentScope[]).map((kind) => ({
      kind,
      key: 'drill-' + kind,
      label: '模拟' + incidentScopes[kind],
      paused: c.controls.some((h) => h.kind === kind),
    }))
  if (me.role !== 'owner') return []
  const result: IncidentTarget[] = []
  const held = governanceQueries(store.db).listIncidentHoldsKindKeyByTeam({ team: t.id })
  const add = (kind: IncidentScope, key: string, label: string, disabled = false) => {
    const paused = disabled || !!t.business?.stops.some((s) => s.kind === kind && s.key === key)
    result.push({
      kind,
      key,
      label: safeLabel(label, incidentScopes[kind] + ' · ' + fingerprint(key).slice(0, 8)),
      paused,
      held: held.some((h) => h.kind === kind && h.key === key),
    })
  }
  if (governanceQueries(store.db).hasGatewaySpacesByTeam({ team: gatewayTableKey(t.id) })) {
    for (const a of getSpace(store, t.id).apps) add('application', a.id, a.name, a.disabled)
  }
  for (const e of t.employees || []) add('staff', e.id, e.code + ' · ' + e.name)
  for (const item of store.registry.list(t.id)) add('connection', item.id, item.name)
  for (const s of t.skills)
    if (skillRight(s, me, 'read') || skillRight(s, me, 'bind')) add('share', s.id, s.name)
  return result
}

// Use the gateway's durable grants, audit and receipt ledger inside the very
// same transaction as the hold. Restoring application access reopens intake
// only. Neither grant revisions nor outstanding writes can be resurrected.
function application(store: Workspace, t: Space, me: Member, key: string, disabled: boolean) {
  const s = getSpace(store, t.id)
  const app = required(
    s.apps.find((a) => a.id === key),
    '接入应用已变更，请重新核对',
  )
  check(app.disabled !== disabled, '应用状态已变化，请刷新后重新核对', 409)
  app.disabled = disabled
  const audit = { by: me.id, enterprise: s.enterprise, app: key, decision: '允许' as const }
  if (disabled) {
    for (const g of s.grants) {
      if (g.app !== key || !['pending', 'active'].includes(g.state)) continue
      const before = grantSummary(g)
      g.state = 'revoked'
      g.revision++
      gatewayEvent(store, t.id, {
        ...audit,
        action: '收回授权',
        grant: g.id,
        service: g.service,
        principal: g.principal,
        receiver: g.receiver,
        version: g.version,
        revision: g.revision,
        before,
        after: grantSummary(g),
      })
    }
    for (const item of receipts(store, t.id))
      if (item.app === key && item.status === 'pending') {
        item.status = 'expired'
        saveReceipt(store, t.id, item)
      }
  }
  gatewayEvent(store, t.id, { ...audit, action: disabled ? '停用应用' : '恢复申请资格' })
  saveSpace(store, s)
}

function change(store: Workspace, t: Space, me: Member, c: Incident, x: Action, h: Hold, stop: boolean) {
  if (h.kind === 'application') return application(store, t, me, h.key, stop)
  const action: Action = {
    op: stop ? 'stop' : 'resume',
    kind: h.kind,
    key: h.key,
    rev: t.business?.revision || 0,
    reason: '异常处置 ' + c.id,
    impactCheck: x.impactCheck === true,
    impactLock: x.impactLock,
  }
  const finish = beginImpact(store, me.id, t, action)
  saveBusinessSettings(store, t, me, action)
  finish()
}
function stamp(store: Workspace, t: Space, h: Hold) {
  if (h.kind === 'application') {
    const s = getSpace(store, t.id)
    const a = s.apps.find((row) => row.id === h.key)
    return fingerprint([gatewayTableKey(t.id), s.boundary, a?.id, a?.owner, a?.access, a?.disabled])
  }
  const stop = t.business?.stops.find((s) => isSame(h, s))
  return fingerprint([stop, t.business?.epochs?.[h.kind + '/' + h.key]])
}
function selected(x: Action) {
  check(typeof x.kind === 'string' && Object.hasOwn(incidentScopes, x.kind), '请选择暂停范围')
  return { kind: x.kind as IncidentScope, key: text(x.key, 160) }
}
function describe(h: Hold) {
  return incidentScopes[h.kind] + ' · ' + fingerprint(h.key).slice(0, 8)
}
export function pause(store: Workspace, t: Space, me: Member, c: Incident, x: Action, now: number) {
  allow(me.role === 'owner' && !me.digital)
  const item = selected(x)
  check(!c.controls.some((h) => isSame(h, item)), '本次事件已暂停该范围', 409)
  const target = required(
    targets(store, t, me, c).find((s) => isSame(s, item)),
    '当前无法选择该范围，请重新核对',
  )
  check(!target.paused || target.held, '该范围已由其他业务操作暂停，不能在此接管或恢复', 409)
  const h = { ...item, stamp: '' }
  if (!c.drill) {
    if (!target.paused) change(store, t, me, c, x, h, true)
    h.stamp = stamp(store, t, h)
    governanceQueries(store.db).addIncidentHolds({
      team: t.id,
      kind: h.kind,
      target: h.key,
      incident: c.id,
      boundary: boundary(t.id, h.kind),
    })
  }
  c.controls.push(h)
  handling(c)
  c.notified = false
  record(store, t.id, c, {
    at: now,
    by: me.id,
    action: target.paused ? 'linked' : 'paused',
    detail: describe(h),
  })
}
export function restore(
  store: Workspace,
  t: Space,
  me: Member,
  c: Incident,
  x: Action,
  now: number,
  proof: string,
) {
  allow(me.role === 'owner' && !me.digital)
  check(c.stage === 'approved', '请先完成独立复核', 409)
  const item = selected(x)
  const h = required(
    c.controls.find((s) => isSame(s, item)),
    '本次事件没有暂停该范围',
  )
  let remains = false
  if (!c.drill) {
    check(h.stamp === stamp(store, t, h), '暂停范围或网关环境发生变化，请先核对原暂停记录', 409)
    const deleted = governanceQueries(store.db).removeIncidentHoldsByTeamKindTarget({
      team: t.id,
      kind: h.kind,
      target: h.key,
      incident: c.id,
      boundary: boundary(t.id, h.kind),
    })
    check(deleted.changes === 1, '本次暂停已变化，请刷新后核实', 409)
    remains = !!governanceQueries(store.db).hasIncidentHoldsByTeamKindTarget({
      team: t.id,
      kind: h.kind,
      target: h.key,
    })
    if (!remains) change(store, t, me, c, x, h, false)
  }
  c.controls = c.controls.filter((s) => s !== h)
  if (!c.controls.length) c.stage = 'restored'
  c.notified = false
  record(store, t.id, c, {
    at: now,
    by: me.id,
    action: remains ? 'released' : 'resumed',
    proof,
    detail: describe(h),
  })
}
