import { isLogReference, logPath } from './logs.ts'
import type { Drill, Report } from './billing.ts'

export type BillingFilters = Record<Parameters<Drill>[0], string>
export const emptyFilters = (): BillingFilters => ({
  user: '',
  employee: '',
  agent: '',
  model: '',
  root: '',
  staffCase: '',
  call: '',
})
const keys = Object.keys(emptyFilters()) as (keyof BillingFilters)[]

// App remounts the page on a tab change. Carry only structured filters in
// the route, and discard them if the team changes.
export function billingPath(
  tab: string,
  team: string,
  filters: BillingFilters,
  days: number,
  from: string,
  to: string,
) {
  const base = tab === 'overview' ? 'usage' : 'usage/' + tab
  if (!['overview', 'ledger', 'monitor', 'analysis'].includes(tab)) return base
  const params = new URLSearchParams()
  for (const k of keys) if (isLogReference(filters[k])) params.set(k, filters[k])
  if (days !== 7) params.set('days', String(days))
  if (!days) {
    params.set('from', from)
    params.set('to', to)
  }
  if (!params.size) return base
  params.set('team', team)
  return 'usage/' + tab + '/?' + params
}
export function billingFilters(path: string, team: string) {
  const p = new URLSearchParams(path.split('/?')[1])
  const search = emptyFilters()
  if (p.get('team') !== team) return { search, days: 7, from: '', to: '' }
  for (const k of keys) {
    const v = p.get(k)
    if (v && isLogReference(v)) search[k] = v
  }
  const days = Number(p.get('days') ?? 7)
  return {
    search,
    days: [0, 1, 7, 14, 30, 90].includes(days) ? days : 7,
    from: p.get('from') || '',
    to: p.get('to') || '',
  }
}
export function billingLogPath(
  id: string,
  team: string,
  period: Pick<Report, 'since' | 'until'>,
  filters: BillingFilters,
) {
  return logPath(id, team, {
    from: period.since,
    to: period.until - 1,
    person: filters.user,
    staff: filters.employee,
    agent: filters.agent,
    model: filters.model,
  })
}
