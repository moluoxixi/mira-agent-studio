import { gatewayServices } from '@mira/domain/gateway'
import type { Employee, PlanGrant } from '@mira/domain/staff'
import type { Space } from '@mira/domain/types'
import { AppError, allow, fingerprint } from '@mira/runner/guards'
import { approvedNow, getSpace, grantStatus } from './gateway-data.ts'
import { gatewayTrust } from './gateway-trust.ts'
import type { Workspace } from '../../infrastructure/storage/workspace.ts'

export const planGrantLost = '关联应用授权已到期、变更或无法核验，请管理员核对授权后重新启用计划'

// This only gates a plan on an approved application registration. An incoming
// client's ticket or verified scope never supplies a credential for a staff job.
export function planGrants(store: Workspace, team: Space, employee: Employee, now = Date.now()) {
  let trust
  try {
    trust = gatewayTrust(team.id)
  } catch (err) {
    if (!(err instanceof AppError)) throw err
    return []
  }
  if (!trust) return []
  const bindings = trust.bindings.filter(
    (b) => b.miraStaff === employee.id && b.purpose === 'position' && b.origin === trust.tenant && b.rule,
  )
  if (!bindings.length) return []
  const space = getSpace(store, team.id)
  if (space.team !== team.id || space.enterprise !== trust.tenant) return []
  return space.grants.flatMap((g) => {
    const binding = bindings.find((b) => b.id === g.binding?.id)
    const app = space.apps.find((a) => a.id === g.app)
    if (
      !binding ||
      !app ||
      app.client !== binding.client ||
      g.service !== binding.service ||
      g.principal !== 'verified' ||
      grantStatus(space, g, app, team.members, now) !== '生效中'
    )
      return []
    const approved = approvedNow(g)
    if (!approved.length) return []
    const source = fingerprint([
      team.id,
      space.enterprise,
      employee.id,
      employee.code,
      app.client,
      binding.id,
      binding.employee,
      binding.rule,
      binding.task,
      binding.service,
    ])
    const approval = fingerprint([
      source,
      space.boundary,
      space.epoch,
      app.id,
      g.id,
      g.revision,
      g.version,
      g.expires,
      approved,
    ])
    return [
      {
        source,
        approval,
        expires: g.expires,
        label: [app.name, binding.label, gatewayServices[g.service], 'v' + g.version].join(' · '),
        reference: '申请 ' + g.id + ' · 修订 ' + g.revision,
      },
    ]
  })
}

export function samePlanGrant(grants: PlanGrant[], grant: PlanGrant) {
  return grants.some(
    (g) => g.approval === grant.approval && g.source === grant.source && g.expires === grant.expires,
  )
}

export function checkPlanGrant(store: Workspace, team: Space, e: Employee, grant?: PlanGrant) {
  if (!grant) return
  allow(samePlanGrant(planGrants(store, team, e), grant), planGrantLost)
}
