import type { Workspace } from '../../infrastructure/storage/workspace.ts'
import type { Space } from '@mira/domain/types'
import { type Alert, type BillingTodo, type Grant, type Rule, scopes } from '@mira/domain/billing'
import { entries } from './billing-data.ts'
import { refreshAlerts } from './usage.ts'
import { assigned } from './billing-admin.ts'
import { collectGaps, expireGrants } from './billing-policy.ts'
import { canReadRoot } from '../case-access/public.ts'

export function grantState(g: Grant): Grant {
  return g.until <= Date.now() && (g.state === 'approved' || g.state === 'pending')
    ? { ...g, state: 'expired' }
    : g
}
export function billingTodos(s: Workspace, team: Space | string, user: string): BillingTodo[] {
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
