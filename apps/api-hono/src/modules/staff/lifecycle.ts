import type { Views } from '../core/public.ts'
import {
  Failure,
  changed,
  conflict,
  found,
  id,
  revision,
  sha256,
  shape,
  space,
  string,
  write,
  type Db03Actor,
  type Json,
} from '../core/public.ts'
import { summary, type StaffDirectory } from './directory.ts'
import type { StaffCases } from './cases.ts'

function stop(staff: StaffDirectory, row: Views['StaffGetView']) {
  const tenant = row.tenant_id,
    employee = row.staff_id
  staff.db.staff.staffStop({ tenantId: tenant, staffId: employee })
  staff.db.staff.staffPause({ tenantId: tenant, staffId: employee })
  staff.db.staff.staffClosePrivate({ updatedMs: Date.now(), tenantId: tenant, staffId: employee })
  staff.db.staff.staffTakeover({ updatedMs: Date.now(), tenantId: tenant, staffId: employee })
}

export function lifecycle(staff: StaffDirectory, cases: StaffCases, a: Db03Actor, op: string, input: Json) {
  const key = id(input, 'staffId'),
    row = staff.profile(a, key)
  revision(input, row.revision)
  const state = row.state
  if (op === 'staff.hire') {
    write(input, 'staffId', 'caseId')
    const trial = found(
      staff.db.staff.staffCase({ tenantId: a.tenant, spaceId: space(a), caseId: id(input, 'caseId') }),
    )
    if (
      state !== 'trial' ||
      key !== trial.staff_id ||
      trial.trial !== 1 ||
      trial.state !== 'closed' ||
      trial.verified_digest == null ||
      row.supervisor !== trial.verified_by
    )
      throw conflict()
    const assignee = staff.executor(staff.assignment(a, trial.assignment_id), true)
    cases.verifyDelivery(a, assignee, trial)
    staff.state(row, 'active', trial.case_id)
  } else {
    write(input, 'staffId')
    switch (op) {
      case 'staff.pause':
        if (!['trial', 'active'].includes(state)) throw conflict()
        stop(staff, row)
        staff.state(row, 'paused', null)
        break
      case 'staff.resume':
        if (state !== 'paused') throw conflict()
        staff.activeSupervisor(row)
        staff.state(row, row.hired_case == null ? 'trial' : 'active', null)
        break
      case 'staff.retire':
        if (state !== 'paused' || staff.db.staff.staffOpenWork({ tenantId: a.tenant, staffId: key }))
          throw conflict()
        staff.state(row, 'retired', null)
        break
      default:
        throw Failure.invisible()
    }
  }
  return summary(staff.profile(a, key))
}

function scope(staff: StaffDirectory, a: Db03Actor, row: Views['StaffGetView'], to: string) {
  const { db } = staff
  const staffId = row.staff_id
  const who = staff.supervisor(a.tenant, space(a), to)
  if (to === row.supervisor || row.state === 'retired') throw Failure.forbidden()
  const activities = db.staff
    .staffCases({ tenantId: a.tenant, staffId, privateOwner: null })
    .filter((item) => !['closed', 'cancelled'].includes(item.state))
    .map((item) => [item.case_id, item.revision, item.state])
  const notes = db.staff
    .staffMemories({ tenantId: a.tenant, staffId, privateOwner: null })
    .map((item) => [item.memory_id, item.revision])
  const schedules = db.staff
    .staffTransferPlans({ tenantId: a.tenant, staffId })
    .map((item) => [item.plan_id, item.revision, item.enabled])
  const digest = sha256(
    JSON.stringify([
      a.tenant,
      a.space,
      staffId,
      row.revision,
      to,
      who.epoch,
      who.membership,
      activities,
      notes,
      schedules,
    ]),
  )
  return { staffId, cases: activities.length, memories: notes.length, plans: schedules.length, digest }
}

export function preview(staff: StaffDirectory, a: Db03Actor, input: Json) {
  shape(input, 'staffId', 'supervisor')
  staff.access.require(a, 'staff.admin')
  return scope(staff, a, staff.profile(a, id(input, 'staffId')), id(input, 'supervisor'))
}

export function transfer(staff: StaffDirectory, a: Db03Actor, input: Json) {
  write(input, 'staffId', 'supervisor', 'digest')
  const staffId = id(input, 'staffId'),
    to = id(input, 'supervisor'),
    row = staff.profile(a, staffId)
  const next = revision(input, row.revision)
  if (scope(staff, a, row, to).digest !== string(input, 'digest')) throw conflict()
  const who = staff.supervisor(a.tenant, space(a), to)
  const handoverId = staff.access.handover(
    a,
    'staff',
    staffId,
    row.supervisor,
    to,
    next,
    id(input, 'requestId'),
  )
  stop(staff, row)
  changed(
    staff.db.staff.staffTransfer({
      supervisor: to,
      supervisorEpoch: who.epoch,
      supervisorMembership: who.membership,
      updatedMs: Date.now(),
      tenantId: a.tenant,
      staffId,
      revision: row.revision,
    }),
  )
  return { ...summary(staff.profile(a, staffId)), handoverId }
}
