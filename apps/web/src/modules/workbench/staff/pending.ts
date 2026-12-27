import { can, PlatformError, post, principal } from '../../../utils/request/platform.ts'
import { staffPath } from './api.ts'
import { statuses, needsAttention } from './plan.ts'

const valid = (id: unknown): id is string => typeof id === 'string' && /^[\w-]{1,96}$/.test(id)

export async function pendingStaff(signal?: AbortSignal) {
  if (!principal.value?.space || !can('staff.read')) return []
  type Item = { staffId: string; caseId: string; state: string; dueMs?: number }
  const data = await post<{ items: Item[] }>(staffPath + 'todo', {}, signal).catch((error) => {
    if (error instanceof PlatformError && error.code === 'CAPABILITY_UNAVAILABLE') return { items: [] }
    throw error
  })
  if (!Array.isArray(data.items)) throw new PlatformError(502, 'BAD_RESPONSE')
  return data.items.map((item) => {
    if (
      !valid(item?.staffId) ||
      !valid(item.caseId) ||
      !needsAttention(item.state) ||
      (item.dueMs !== undefined && (!Number.isSafeInteger(item.dueMs) || item.dueMs <= 0))
    )
      throw new PlatformError(502, 'BAD_RESPONSE')
    return {
      kind: 'staff' as const,
      id: item.caseId,
      label: '岗位 ' + item.staffId,
      state: statuses[item.state],
      path: 'staff/' + item.staffId + '/' + item.caseId,
      ...(item.dueMs === undefined ? {} : { expiresMs: item.dueMs }),
    }
  })
}
