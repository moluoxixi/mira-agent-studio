import {
  Failure,
  asObject,
  bool,
  changed,
  choice,
  found,
  id,
  list,
  positive,
  revision,
  shape,
  string,
  text,
  write,
  type Db03Actor,
  type Json,
  type Row,
} from '../core/public.ts'
import { sameActor, type StaffDirectory } from './directory.ts'

const memory = 'staff.memory'

function owner(staff: StaffDirectory, a: Db03Actor, employee: Row, input: Json) {
  staff.access.require(a, memory)
  if (choice(input, 'scope', 'staff', 'personal') === 'staff') {
    staff.requireSupervisor(a, employee)
    return null
  }
  staff.personalGrant(a, employee)
  return a.actor
}

export function memories(staff: StaffDirectory, a: Db03Actor, input: Json) {
  shape(input, 'staffId', 'scope')
  const key = id(input, 'staffId')
  const who = owner(staff, a, staff.profile(a, key), input)
  const items = staff.db.all('staff.memories', a.tenant, key, who).map((row) => ({
    ...staff.access.content(a, memory, row.text('content_id')),
    memoryId: row.text('memory_id'),
    revision: row.number('revision'),
    pinned: row.number('pinned') === 1,
  }))
  return { items }
}

export function requireOwner(staff: StaffDirectory, a: Db03Actor, profile: Row, note: Row) {
  const who = note.fields.private_owner == null ? null : note.text('private_owner')
  if (who == null) staff.requireSupervisor(a, profile)
  else if (who !== a.actor) throw Failure.invisible()
  else staff.personalGrant(a, profile)
  return who
}

export function edit(staff: StaffDirectory, a: Db03Actor, op: string, input: Json) {
  const { db, access } = staff
  const employee = id(input, 'staffId'),
    memoryId = id(input, 'memoryId')
  const deleting = op.endsWith('delete')
  if (deleting) write(input, 'staffId', 'memoryId', 'evidence')
  else write(input, 'staffId', 'memoryId', 'scope', 'text', 'pinned', 'evidence')
  const profile = staff.profile(a, employee)
  if (profile.text('state') !== 'active') throw Failure.forbidden()
  const old = db.one('staff.memory', a.tenant, employee, memoryId)
  const who = deleting ? requireOwner(staff, a, profile, found(old)) : owner(staff, a, profile, input)
  if (old && (old.fields.private_owner !== who || old.text('state') !== 'current')) throw Failure.invisible()
  const next = revision(input, old?.number('revision') ?? 0)
  if (old) changed(db.update('staff.archiveMemory', a.tenant, employee, memoryId, next - 1))
  const pinned = !deleting && bool(input, 'pinned')
  const details: Json = { evidence: text(input, 'evidence', 2000) }
  if (!deleting) {
    const active = db.all('staff.memories', a.tenant, employee, who)
    if (active.length >= 100 || (pinned && active.filter((row) => row.number('pinned') === 1).length >= 3))
      throw new Failure(409, 'MEMORY_LIMIT')
    const body = text(input, 'text', 1000)
    if ([...body].length > 500) throw Failure.invalid()
    details.text = body
  }
  changed(
    db.update(
      'staff.saveMemory',
      a.tenant,
      employee,
      memoryId,
      next,
      who,
      a.actor,
      pinned ? 1 : 0,
      deleting ? 'deleted' : 'current',
      access.putContent(a, memory, details),
      Date.now(),
    ),
  )
  if (old) {
    for (const item of db.all('staff.activeSelections', a.tenant, employee, who)) {
      const selection = access.load(a.tenant, 'staff.selection', item.text('memory_selection'))
      const used = list(selection, 'used', 5).map(asObject)
      if (used.some((note) => id(note, 'memoryId') === memoryId && positive(note, 'revision') === next - 1))
        changed(
          db.update(
            'staff.advance',
            'human',
            Date.now(),
            null,
            null,
            null,
            a.tenant,
            item.text('case_id'),
            item.number('revision'),
          ),
        )
    }
  }
  return { memoryId, revision: next, deleted: deleting }
}

function recipient(role: Row) {
  return role.text(role.text('mode') === 'position' ? 'supervisor' : 'principal_id')
}

export function select(staff: StaffDirectory, item: Row, role: Row, question: string) {
  const tenant = item.text('tenant_id')
  if (!staff.access.eligible(tenant, recipient(role), memory)) throw Failure.forbidden()
  const notes = staff.db.all('staff.memories', tenant, item.text('staff_id'), item.fields.private_owner)
  const points = new Set([...question].filter((s) => /[\p{L}\p{Nd}]/u.test(s)))
  return notes
    .map((row) => {
      const body = string(staff.access.load(tenant, memory, row.text('content_id')), 'text')
      const relevance = [...new Set(body)].filter((s) => points.has(s)).length
      return {
        text: body,
        memoryId: row.text('memory_id'),
        revision: row.number('revision'),
        relevance,
        pinned: row.number('pinned'),
        changed: row.number('changed_ms'),
      }
    })
    .sort((a, b) => b.pinned - a.pinned || b.relevance - a.relevance || b.changed - a.changed)
    .slice(0, 5)
}

// Memory is selected at submission. A revoked or revised entry invalidates that
// exact round at execution and disclosure; it is never silently substituted.
export function requireSelection(staff: StaffDirectory, a: Db03Actor, job: string, dispatch = false) {
  const { db, access } = staff
  const round = found(db.one('staff.selected', a.tenant, job, a.space))
  if (dispatch && (round.text('state') !== 'working' || round.number('due_ms') <= Date.now()))
    throw Failure.forbidden()
  const role = staff.assignment(a, round.text('assignment_id'))
  if (!sameActor(a, staff.executor(role, false))) throw Failure.forbidden()
  const selection = access.content(a, 'staff.selection', round.text('memory_selection'))
  const notes = list(selection, 'used', 5).map(asObject)
  if (notes.length && !access.eligible(a.tenant, recipient(role), memory)) throw Failure.forbidden()
  for (const note of notes) {
    const item = db.one('staff.memory', a.tenant, round.text('staff_id'), id(note, 'memoryId'))
    if (
      !item ||
      item.text('state') !== 'current' ||
      item.number('revision') !== positive(note, 'revision') ||
      item.fields.private_owner !== round.fields.private_owner
    )
      throw Failure.forbidden()
  }
}
