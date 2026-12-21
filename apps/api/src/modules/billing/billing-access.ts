import type { Store } from '../../infrastructure/storage/store.ts'
import type { Member } from '@mira/contracts/identity'
import type { Space } from '@mira/domain/types'
import type { StaffCase } from '@mira/domain/staff'
import { privateScope, visible, current } from '../staff/public.ts'
import { parseRow } from './billing-data.ts'

// A task can outlive its runs. Check both indexes before accepting a direct
// link, an action or a reassignment on a task-specific budget alert.
export function canReadRoot(s: Store, t: Space, me: Member, root?: string) {
  if (!root) return true
  const refs = s.db
    .prepare(
      `
    SELECT json_extract(body,'$.staffCase') AS id FROM billingCalls
      WHERE team=? AND root=? AND json_extract(body,'$.staffCase') IS NOT NULL
    UNION SELECT json_extract(body,'$.staffCase') FROM runs WHERE team=? AND
      coalesce(json_extract(body,'$.job'),json_extract(body,'$.trace'),id)=? AND json_extract(body,'$.staffCase') IS NOT NULL
    UNION SELECT json_extract(body,'$.assignment.caseId') FROM jobs
      WHERE team=? AND id=? AND json_extract(body,'$.assignment.caseId') IS NOT NULL`,
    )
    .all(t.id, root, t.id, root, t.id, root)
  if (!refs.length) return true
  const { canRead } = caseScope(s, t, me)
  return refs.every((r) => canRead(String(r.id)))
}

// Keep the access proof server-side. The only per-case data exposed in billing is its ID.
export function caseScope(s: Store, t: Space, me?: Member) {
  const cases = new Map<string, StaffCase & { scope?: string; deliveries?: number }>()
  const readable = new Set<string>()
  for (const row of s.db
    .prepare(
      `SELECT json_object(
    'id',id,'scope',lane,'staff',employee,'lane',json_extract(body,'$.lane'),
    'status',json_extract(body,'$.status'),'created',json_extract(body,'$.created'),
    'agent',json_extract(body,'$.agent'),'parent',json_extract(body,'$.parent'),
    'reviewed',json_extract(body,'$.reviewed'),'reworks',json_extract(body,'$.reworks'),
    'trial',json_extract(body,'$.trial'),'baselineMinutes',json_extract(body,'$.baselineMinutes'),
    'delegatedUntil',json_extract(body,'$.delegatedUntil'),'deadline',json_extract(body,'$.deadline'),
    'takeover',coalesce(json_extract(body,'$.takeover'),0) OR EXISTS(SELECT 1 FROM json_each(body,'$.events') WHERE json_extract(value,'$.action')='已人工接管'),
    'deliveries',(SELECT count(*) FROM json_each(body,'$.events') WHERE json_extract(value,'$.job') IS NOT NULL)
  ) AS body FROM staffCases WHERE team=?`,
    )
    .all(t.id)) {
    const c = parseRow<StaffCase & { scope: string }>(row)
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
