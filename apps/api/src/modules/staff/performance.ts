import { staffQueries } from './repository.generated.ts'
import type { Baseline } from '@mira/domain/billing'
import { entry as billingEntry } from '../billing/public.ts'
import type { Action, Space } from '@mira/domain/types'
import type { Member } from '@mira/contracts/identity'
import type { Employee } from '@mira/domain/staff'
import type { StaffPerformance } from '@mira/contracts/staff'
import { number } from '../../domain/core.ts'
import type { CaseFile } from '../../domain/staff-records.ts'
import { day } from './staff-data.ts'
import { laneFor, postVisible } from '../../domain/staff-access.ts'
import { stalePersonal } from './recipients.ts'
import type { StaffRecords } from './records.ts'

function amount(n: number) {
  return Math.round(n * 1e8) / 1e8
}
export function performance(
  records: StaffRecords,
  team: Space,
  me: Member,
  e: Employee,
  x: Action,
): StaffPerformance {
  const lane = x.lane
  const scope = laneFor(me, e, lane)
  const days = number(x.days ?? 0, 366, 0)
  const now = Date.now()
  const offset = 8 * 3600000
  const since = days ? (Math.floor((now + offset) / day) - days + 1) * day - offset : 0
  // Use settled/estimated invoice amounts including external charges. Fall
  // back to legacy runs only where no charge row already accounts for them.
  const rows = staffQueries(records.db).listStaffCasesByTeamEmployeeLane({
    team: team.id,
    id: e.id,
    lane: scope,
    since,
  })
  const items: StaffPerformance['items'] = []
  for (const row of rows) {
    const c = JSON.parse(String(row.body)) as CaseFile
    if (lane === 'post' ? !postVisible(me, e, c) : stalePersonal(c, e, now)) continue
    const { id, title, created, ended, status, deadline } = c
    const takeover = !!c.takeover || c.events.some((v) => v.action === '已人工接管')
    const reviewed = !!c.reviewed && status !== 'cancelled'
    const passed = reviewed && status === 'closed' && !!c.reviewed?.passed
    const firstPassed = passed && !takeover && !c.reworks && c.events.filter((v) => v.job).length === 1
    const overdue = status !== 'cancelled' && (!!c.overdue || !!c.escalated || (ended ?? now) > deadline)
    items.push({
      id,
      title,
      status,
      created,
      ended,
      deadline,
      overdue,
      firstPassed,
      reviewed,
      passed,
      takeover,
      cost: amount(Number(row.cost || 0)),
      estimated: !!row.estimated,
      unpriced: !!row.unpriced,
    })
  }
  const total = items.length
  const completed = items.filter((i) => i.status === 'closed').length
  const cancelled = items.filter((i) => i.status === 'cancelled').length
  const reviewed = items.filter((i) => i.reviewed).length
  const firstPassed = items.filter((i) => i.firstPassed).length
  const passed = items.filter((i) => i.passed).length
  const takeovers = items.filter((i) => i.takeover).length
  const cost = amount(items.reduce((sum, i) => sum + i.cost, 0))
  const unpriced = items.some((i) => i.unpriced)
  const rate = (n: number, base: number) => (base ? Math.round((n * 10000) / base) / 100 : undefined)
  const stats: StaffPerformance = {
    lane,
    total,
    completed,
    cancelled,
    reviewed,
    firstPassed,
    passed,
    takeovers,
    overdue: items.filter((i) => i.overdue).length,
    firstPassRate: rate(firstPassed, reviewed),
    passRate: rate(passed, reviewed),
    takeoverRate: rate(takeovers, total),
    cost,
    unpriced,
    unitCost: total && !unpriced ? amount(cost / total) : undefined,
    estimated: items.some((i) => i.estimated),
    items,
  }
  const baseline = lane === 'post' && billingEntry<Baseline>(records.store, team.id, 'baseline', e.id)
  if (baseline) {
    stats.baselineMinutes = baseline.minutes
    stats.savedMinutes = Math.round((baseline.minutes * passed - baseline.reviewMinutes * reviewed) * 10) / 10
  }
  if (x.export === true)
    records.audit(team.id, me.name, lane === 'post' ? '导出岗位工作报告' : '导出本人的委托报告', e)
  return stats
}
