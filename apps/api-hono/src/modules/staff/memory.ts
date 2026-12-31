import type { Views } from '../core/public.ts'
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
  space,
  string,
  text,
  write,
  type Actor,
  type Json,
} from '../core/public.ts'
import { sameActor, type StaffDirectory } from './directory.ts'
import { StaffStore } from './store.generated.ts'

const memory = 'staff.memory'

function owner(staff: StaffDirectory, a: Actor, employee: Views['StaffGetView'], input: Json) {
  staff.access.require(a, memory)
  if (choice(input, 'scope', 'staff', 'personal') === 'staff') {
    staff.requireSupervisor(a, employee)
    return null
  }
  staff.personalGrant(a, employee)
  return a.actor
}

export function memories(staff: StaffDirectory, a: Actor, input: Json) {
  shape(input, 'staffId', 'scope')
  const key = id(input, 'staffId')
  const who = owner(staff, a, staff.profile(a, key), input)
  const items = new StaffStore(staff.db)
    .staffMemories({ tenantId: a.tenant, staffId: key, privateOwner: who })
    .map((row) => ({
      ...staff.access.content(a, memory, row.content_id),
      memoryId: row.memory_id,
      revision: row.revision,
      pinned: row.pinned === 1,
    }))
  return { items }
}

export function requireOwner(
  staff: StaffDirectory,
  a: Actor,
  profile: Views['StaffGetView'],
  note: Views['StaffMemoryView'],
) {
  const who = note.private_owner == null ? null : note.private_owner
  if (who == null) staff.requireSupervisor(a, profile)
  else if (who !== a.actor) throw Failure.invisible()
  else staff.personalGrant(a, profile)
  return who
}

export function edit(staff: StaffDirectory, a: Actor, op: string, input: Json) {
  const store = new StaffStore(staff.db)
  const { access } = staff
  const employee = id(input, 'staffId'),
    memoryId = id(input, 'memoryId')
  const deleting = op.endsWith('delete')
  if (deleting) write(input, 'staffId', 'memoryId', 'evidence')
  else write(input, 'staffId', 'memoryId', 'scope', 'text', 'pinned', 'evidence')
  const profile = staff.profile(a, employee)
  if (profile.state !== 'active') throw Failure.forbidden()
  const old = store.staffMemory({ tenantId: a.tenant, staffId: employee, memoryId })
  const who = deleting ? requireOwner(staff, a, profile, found(old)) : owner(staff, a, profile, input)
  if (old && (old.private_owner !== who || old.state !== 'current')) throw Failure.invisible()
  const next = revision(input, old?.revision ?? 0)
  if (old)
    changed(store.staffArchiveMemory({ tenantId: a.tenant, staffId: employee, memoryId, revision: next - 1 }))
  const pinned = !deleting && bool(input, 'pinned')
  const details: Json = { evidence: text(input, 'evidence', 2000) }
  if (!deleting) {
    const active = store.staffMemories({ tenantId: a.tenant, staffId: employee, privateOwner: who })
    if (active.length >= 100 || (pinned && active.filter((row) => row.pinned === 1).length >= 3))
      throw new Failure(409, 'MEMORY_LIMIT')
    const body = text(input, 'text', 1000)
    if ([...body].length > 500) throw Failure.invalid()
    details.text = body
  }
  changed(
    store.staffSaveMemory({
      tenantId: a.tenant,
      staffId: employee,
      memoryId,
      revision: next,
      privateOwner: who,
      actor: a.actor,
      pinned: pinned ? 1 : 0,
      state: deleting ? 'deleted' : 'current',
      contentId: access.putContent(a, memory, details),
      changedMs: Date.now(),
    }),
  )
  if (old) {
    for (const item of store.staffActiveSelections({
      tenantId: a.tenant,
      staffId: employee,
      privateOwner: who,
    })) {
      const selection = access.load(a.tenant, 'staff.selection', item.memory_selection)
      const used = list(selection, 'used', 5).map(asObject)
      if (used.some((note) => id(note, 'memoryId') === memoryId && positive(note, 'revision') === next - 1))
        changed(
          store.staffAdvance({
            state: 'human',
            updatedMs: Date.now(),
            verifiedJob: null,
            verifiedBy: null,
            verifiedDigest: null,
            tenantId: a.tenant,
            caseId: item.case_id,
            revision: item.revision,
          }),
        )
    }
  }
  return { memoryId, revision: next, deleted: deleting }
}

function recipient(role: Views['StaffAssignmentView']) {
  return role.mode === 'position' ? role.supervisor : role.principal_id
}

export function select(
  staff: StaffDirectory,
  item: Views['StaffCaseView'],
  role: Views['StaffAssignmentView'],
  question: string,
) {
  const tenant = item.tenant_id
  if (!staff.access.eligible(tenant, recipient(role), memory)) throw Failure.forbidden()
  const notes = new StaffStore(staff.db).staffMemories({
    tenantId: tenant,
    staffId: item.staff_id,
    privateOwner: item.private_owner,
  })
  const points = new Set([...question].filter((s) => /[\p{L}\p{Nd}]/u.test(s)))
  return notes
    .map((row) => {
      const body = string(staff.access.load(tenant, memory, row.content_id), 'text')
      const relevance = [...new Set(body)].filter((s) => points.has(s)).length
      return {
        text: body,
        memoryId: row.memory_id,
        revision: row.revision,
        relevance,
        pinned: row.pinned,
        changed: row.changed_ms,
      }
    })
    .sort((a, b) => b.pinned - a.pinned || b.relevance - a.relevance || b.changed - a.changed)
    .slice(0, 5)
}

// Memory is selected at submission. A revoked or revised entry invalidates that
// exact round at execution and disclosure; it is never silently substituted.
export function requireSelection(staff: StaffDirectory, a: Actor, job: string, dispatch = false) {
  const store = new StaffStore(staff.db)
  const { access } = staff
  const round = found(store.staffSelected({ tenantId: a.tenant, jobId: job, spaceId: space(a) }))
  if (dispatch && (round.state !== 'working' || round.due_ms <= Date.now())) throw Failure.forbidden()
  const role = staff.assignment(a, round.assignment_id)
  if (!sameActor(a, staff.executor(role, false))) throw Failure.forbidden()
  const selection = access.content(a, 'staff.selection', round.memory_selection)
  const notes = list(selection, 'used', 5).map(asObject)
  if (notes.length && !access.eligible(a.tenant, recipient(role), memory)) throw Failure.forbidden()
  for (const note of notes) {
    const item = store.staffMemory({
      tenantId: a.tenant,
      staffId: round.staff_id,
      memoryId: id(note, 'memoryId'),
    })
    if (
      !item ||
      item.state !== 'current' ||
      item.revision !== positive(note, 'revision') ||
      item.private_owner !== round.private_owner
    )
      throw Failure.forbidden()
  }
}
