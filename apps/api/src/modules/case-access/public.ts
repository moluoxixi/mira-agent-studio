import { privateScope } from '../../domain/core.ts'
import { caseAccessQueries } from './repository.generated.ts'
import type { Workspace } from '../../infrastructure/storage/workspace.ts'
import type { Member } from '@mira/contracts/identity'
import type { Space } from '@mira/domain/types'
import type { StaffCase } from '@mira/domain/staff'
import { visible, current } from '../../domain/staff-access.ts'
import { parse } from '../../infrastructure/storage/row.ts'

// A task can outlive its runs. Check both indexes before accepting a direct
// link, an action or a reassignment on a task-specific budget alert.
export function canReadRoot(s: Workspace, t: Space, me: Member, root?: string) {
  if (!root) return true
  const refs = caseAccessQueries(s.db).listCanReadRoot({ team: t.id, root })
  if (!refs.length) return true
  const { canRead } = caseScope(s, t, me)
  return refs.every((r) => canRead(String(r.id)))
}

// Keep the access proof server-side. The only per-case data exposed in billing is its ID.
export function caseScope(s: Workspace, t: Space, me?: Member) {
  const cases = new Map<string, StaffCase & { scope?: string; deliveries?: number }>()
  const readable = new Set<string>()
  for (const row of caseAccessQueries(s.db).listStaffCasesBodyByTeam({ team: t.id })) {
    const c = parse<StaffCase & { scope: string }>(row)
    cases.set(c.id, c)
    if (!me) continue
    if (c.lane === 'post' && c.scope === 'post' && me.role === 'owner') readable.add(c.id)
    if (
      c.lane === 'personal' &&
      c.scope === privateScope(me) &&
      (c.delegatedUntil ?? c.deadline ?? 0) > Date.now() &&
      t.employees?.some((e) => e.id === c.staff && e.status === 'active' && current(e) && visible(me, e))
    )
      readable.add(c.id)
  }
  return { cases, readable, canRead: (id?: string) => !id || readable.has(id) }
}
