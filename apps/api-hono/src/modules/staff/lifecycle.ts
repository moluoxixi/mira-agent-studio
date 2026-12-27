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
  type Row,
} from '../core/public.ts'
import { summary, type StaffDirectory } from './directory.ts'
import type { StaffCases } from './cases.ts'

function stop(staff: StaffDirectory, row: Row) {
  const tenant = row.text('tenant_id'),
    employee = row.text('staff_id')
  staff.db.update('staff.stop', tenant, employee)
  staff.db.update('staff.pause', tenant, employee)
  staff.db.update('staff.closePrivate', Date.now(), tenant, employee)
  staff.db.update('staff.takeover', Date.now(), tenant, employee)
}

export function lifecycle(staff: StaffDirectory, cases: StaffCases, a: Db03Actor, op: string, input: Json) {
  const key = id(input, 'staffId'),
    row = staff.profile(a, key)
  revision(input, row.number('revision'))
  const state = row.text('state')
  if (op === 'staff.hire') {
    write(input, 'staffId', 'caseId')
    const trial = found(staff.db.one('staff.case', a.tenant, a.space, id(input, 'caseId')))
    if (
      state !== 'trial' ||
      key !== trial.text('staff_id') ||
      trial.number('trial') !== 1 ||
      trial.text('state') !== 'closed' ||
      trial.fields.verified_digest == null ||
      row.text('supervisor') !== trial.fields.verified_by
    )
      throw conflict()
    const assignee = staff.executor(staff.assignment(a, trial.text('assignment_id')), true)
    cases.verifyDelivery(a, assignee, trial)
    staff.state(row, 'active', trial.text('case_id'))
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
        staff.state(row, row.fields.hired_case == null ? 'trial' : 'active', null)
        break
      case 'staff.retire':
        if (state !== 'paused' || staff.db.one('staff.openWork', a.tenant, key)) throw conflict()
        staff.state(row, 'retired', null)
        break
      default:
        throw Failure.invisible()
    }
  }
  return summary(staff.profile(a, key))
}

function scope(staff: StaffDirectory, a: Db03Actor, row: Row, to: string) {
  const { db } = staff
  const staffId = row.text('staff_id')
  const who = staff.supervisor(a.tenant, space(a), to)
  if (to === row.text('supervisor') || row.text('state') === 'retired') throw Failure.forbidden()
  const activities = db
    .all('staff.cases', a.tenant, staffId, null)
    .filter((item) => !['closed', 'cancelled'].includes(item.text('state')))
    .map((item) => [item.text('case_id'), item.number('revision'), item.text('state')])
  const notes = db
    .all('staff.memories', a.tenant, staffId, null)
    .map((item) => [item.text('memory_id'), item.number('revision')])
  const schedules = db
    .all('staff.transferPlans', a.tenant, staffId)
    .map((item) => [item.text('plan_id'), item.number('revision'), item.number('enabled')])
  const digest = sha256(
    JSON.stringify([
      a.tenant,
      a.space,
      staffId,
      row.number('revision'),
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
  const next = revision(input, row.number('revision'))
  if (scope(staff, a, row, to).digest !== string(input, 'digest')) throw conflict()
  const who = staff.supervisor(a.tenant, space(a), to)
  const handoverId = staff.access.handover(
    a,
    'staff',
    staffId,
    row.text('supervisor'),
    to,
    next,
    id(input, 'requestId'),
  )
  stop(staff, row)
  changed(
    staff.db.update(
      'staff.transfer',
      to,
      who.epoch,
      who.membership,
      Date.now(),
      a.tenant,
      staffId,
      row.number('revision'),
    ),
  )
  return { ...summary(staff.profile(a, staffId)), handoverId }
}
