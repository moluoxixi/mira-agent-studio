import type { Store } from '../../infrastructure/storage/store.ts'
import type { Action, Space } from '@mira/domain/types'
import type { Member } from '@mira/contracts/identity'
import {
  type Alert,
  type BillingTodo,
  type Grant,
  type Rule,
  type Baseline,
  type Rate,
  type Invoice,
  type Decision,
  type Panel,
  scopes,
} from '@mira/domain/billing'
import { audit, entries, parseRow } from './billing-data.ts'
import { refreshAlerts } from './usage.ts'
import { allow, text, required } from '@mira/runner/guards'
import { metrics, platformOverview } from './billing-report.ts'
import { manage, assigned, platformChange } from './billing-admin.ts'
import { collectGaps, expireGrants, limits as allLimits } from './billing-policy.ts'
import { logsApi } from '../logs/public.ts'
import type { LogPage } from '@mira/domain/logs'
import { canReadRoot, caseScope } from './billing-access.ts'

function grantState(g: Grant): Grant {
  return g.until <= Date.now() && (g.state === 'approved' || g.state === 'pending')
    ? { ...g, state: 'expired' }
    : g
}
export function billingTodos(s: Store, team: Space | string, user: string): BillingTodo[] {
  const { team: t, me } = s.space(user, typeof team === 'string' ? team : team.id)
  expireGrants(s, t, Date.now())
  collectGaps(s, t)
  if (entries<Rule>(s, t.id, 'rule').length) refreshAlerts(s, t)
  const out: BillingTodo[] = []
  for (const a of entries<Alert>(s, t.id, 'alert')) {
    if (a.ack || a.recovered || assigned(t, a).id !== me.id || (a.until && a.until <= Date.now())) continue
    if (!canReadRoot(s, t, me, a.root)) continue
    out.push({
      id: a.id,
      title: a.title,
      owner: me.id,
      at: a.at,
      due: a.until,
      path: 'usage/alerts/' + a.id,
      action: '确认告警',
    })
  }
  for (const g of entries<Grant>(s, t.id, 'grant')) {
    if (
      grantState(g).state !== 'pending' ||
      !(g.scope === 'platform' ? s.registry.operator(user) : me.role === 'owner')
    )
      continue
    if (!canReadRoot(s, t, me, g.root)) continue
    out.push({
      id: g.id,
      title: scopes[g.scope] + '临时提额',
      owner: me.id,
      at: g.at,
      due: g.until,
      path: 'usage/grants/' + g.id,
      action: '审批额度',
    })
  }
  return out
}
function panel(s: Store, t: Space, me: Member, x: Action): Panel {
  const admin = me.role === 'owner'
  const { canRead } = caseScope(s, t, me)
  const hiddenRoots = new Set<string>()
  for (const row of s.db
    .prepare(
      "SELECT id,json_extract(body,'$.assignment.caseId') AS staffCase FROM jobs WHERE team=? AND json_extract(body,'$.assignment.caseId') IS NOT NULL",
    )
    .all(t.id)) {
    if (!canRead(String(row.staffCase))) hiddenRoots.add(String(row.id))
  }
  for (const row of s.db
    .prepare(
      "SELECT DISTINCT coalesce(json_extract(body,'$.job'),json_extract(body,'$.trace'),id) AS root, json_extract(body,'$.staffCase') AS staffCase FROM runs WHERE team=? AND json_extract(body,'$.staffCase') IS NOT NULL",
    )
    .all(t.id)) {
    if (!canRead(String(row.staffCase))) hiddenRoots.add(String(row.root))
  }
  // Calls and previous receipts can outlive the run. Resolve visibility by
  // call ID so a correction never makes the superseded receipt public again.
  const hiddenCalls = new Set<string>()
  for (const row of s.db
    .prepare(
      "SELECT id,root,json_extract(body,'$.staffCase') AS staffCase FROM billingCalls WHERE team=? AND json_extract(body,'$.staffCase') IS NOT NULL",
    )
    .all(t.id)) {
    if (canRead(String(row.staffCase))) continue
    hiddenRoots.add(String(row.root))
    hiddenCalls.add(String(row.id))
  }
  const invoices = admin ? entries<Invoice>(s, t.id, 'invoice') : []
  const hiddenReceipts = new Set(
    invoices
      .filter((v) => hiddenCalls.has(v.call) || (v.matched && hiddenCalls.has(v.matched)))
      .map((v) => v.id),
  )
  const root = x.root ? text(x.root, 180) : undefined
  if (root) allow(admin && !hiddenRoots.has(root))
  collectGaps(s, t)
  const limits = refreshAlerts(s, t, root)
  const visible = (r?: string) => !r || !hiddenRoots.has(r)
  const actions =
    admin && x.section !== 'basic'
      ? entries<Decision>(s, t.id, 'audit').filter(
          (a) =>
            canRead(a.staffCase) &&
            visible(a.root) &&
            (!a.call || !hiddenCalls.has(a.call)) &&
            (!a.receipt || !hiddenReceipts.has(a.receipt)),
        )
      : []
  if (admin && x.section === 'audit') {
    // Older settings and authorisation entries have no before/after snapshot.
    // Read them through the log centre so visibility and audit IDs stay identical.
    const existing = new Set(actions.map((a) => a.id))
    let offset = 0
    for (;;) {
      const history = logsApi(s, me.id, {
        op: 'list',
        team: t.id,
        filter: { kind: 'audit' },
        offset,
        size: 300,
      }) as LogPage
      for (const e of history.items) {
        if (
          existing.has(e.id) ||
          e.source === 'billing' ||
          !canRead(e.caseId) ||
          !visible(e.root) ||
          (e.call && hiddenCalls.has(e.call)) ||
          (e.receipt && hiddenReceipts.has(e.receipt)) ||
          !/(授权|审批|模型配置|配额|平台额度|更新团队设置|更改角色|移除成员|移交)/.test(e.action)
        )
          continue
        actions.push({
          id: e.id,
          at: e.at,
          action: e.action,
          by: e.actor || '系统',
          target: e.target || t.id,
          receipt: e.receipt,
          call: e.call,
          run: e.run,
          root: e.root,
          staffCase: e.caseId,
          reason: '引用日志中心记录，原始变更未提供完整快照',
        })
      }
      offset += history.items.length
      if (!history.items.length || offset >= history.total) break
    }
    actions.sort((a, b) => b.at - a.at)
  }
  return {
    limits: limits.filter((b) => admin || (b.scope === 'member' && b.target === me.id)),
    requestable: admin ? [] : allLimits(s, t).filter((v) => v.scope === 'team' && (v.calls || v.cost)),
    rules: admin ? entries<Rule>(s, t.id, 'rule') : [],
    alerts: entries<Alert>(s, t.id, 'alert')
      .filter((a) => visible(a.root) && (admin || assigned(t, a).id === me.id))
      .map((a) =>
        admin
          ? a
          : {
              ...a,
              target: '',
              root: undefined,
              by: undefined,
              event: undefined,
              transferredBy: undefined,
              resolvedBy: undefined,
            },
      ),
    grants: entries<Grant>(s, t.id, 'grant')
      .filter((g) => visible(g.root) && (admin || g.user === me.id))
      .map(grantState),
    baselines: admin ? entries<Baseline>(s, t.id, 'baseline') : [],
    rates: admin ? entries<Rate>(s, t.id, 'rate') : [],
    invoices: invoices.filter((v) => !hiddenReceipts.has(v.id)),
    audits: actions,
  }
}
export function billingApi(s: Store, user: string, x: Action) {
  // Export and audit must succeed together, including every selected team.
  if ((x.op === 'export' || x.op === 'platform.export') && !s.db.isTransaction)
    return s.atomic(() => executeBilling(s, user, x))
  return executeBilling(s, user, x)
}
function executeBilling(s: Store, user: string, x: Action) {
  if (x.op === 'platform' || x.op === 'platform.export') {
    const teams = platformOverview(s, user, x)
    if (x.op === 'platform.export')
      for (const t of teams)
        audit(s, t.id, {
          action: '导出运营汇总',
          by: user,
          target: t.id,
          count: 1,
          reason: '平台汇总，不含个人明细',
        })
    return teams
  }
  if (x.op === 'platform.requests') {
    allow(s.registry.operator(user))
    return s.db
      .prepare('SELECT id FROM spaces')
      .all()
      .map((row) => ({
        team: String(row.id),
        requests: entries<Grant>(s, String(row.id), 'grant')
          .filter((g) => g.scope === 'platform' && grantState(g).state === 'pending')
          .map(({ id, amount, metric, reason, until }) => ({ id, amount, metric, reason, until })),
      }))
  }
  if (x.platform === true) {
    allow(s.registry.operator(user))
    return s.atomic(() => {
      const t = parseRow<Space>(
        required(s.db.prepare('SELECT body FROM spaces WHERE id=?').get(text(x.team))),
      )
      return platformChange(s, t, user, x)
    })
  }
  const { team: t, me } = s.space(user, text(x.team))
  allow(!me.digital)
  if (x.op === 'report' || x.op === 'export') {
    const result = metrics(s, t, me, x)
    if (x.op === 'export')
      audit(s, t.id, {
        by: user,
        target: t.id,
        action: '导出用量账单',
        count: result.charges.length,
        after: { since: result.since, until: result.until },
        reason: '按当前授权范围导出',
      })
    return result
  }
  if (x.op === 'todos') return billingTodos(s, t, user)
  return s.atomic(() => {
    if (x.op === 'panel') return panel(s, t, me, x)
    return manage(s, t, me, x)
  })
}
