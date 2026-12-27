import { can, PlatformError, principal } from '../../../utils/request/platform.ts'
import { pendingBusiness } from '../../management/business/public.ts'
import { endpoint, rows } from '../../management/governance/public.ts'
import { listRequests } from '../../management/usage/public.ts'
import { pendingStaff } from '../staff/public.ts'
import { jobLabel } from '../tasks/public.ts'
import { platformApi } from './api.ts'
import { listNotices, noticeStage } from './client.ts'

export type Pending = {
  kind: 'staff' | 'business' | 'task' | 'incident' | 'budget'
  id: string
  label: string
  state: string
  path: string
  expiresMs?: number
}
const page = endpoint(platformApi.tasks, { items: 'array', more: 'boolean' })
const valid = (id: string) => /^[\w-]{1,96}$/.test(id)
async function ownTasks(signal?: AbortSignal) {
  const tasks: Pending[] = []
  let after: string | undefined
  for (;;) {
    const response = await page({ after }, signal)
    const items = rows(response.items, {
      jobId: 'string',
      agentId: 'string',
      state: 'string',
      version: 'number',
      updatedMs: 'number',
    })
    if (items.length > 50 || (response.more && items.length !== 50))
      throw new PlatformError(502, 'BAD_RESPONSE')
    for (const item of items) {
      if (!valid(item.jobId) || !valid(item.agentId) || item.jobId <= (after ?? '') || item.version < 1)
        throw new PlatformError(502, 'BAD_RESPONSE')
      after = item.jobId
      tasks.push({
        kind: 'task',
        id: item.jobId,
        label: item.agentId + ' · 版本 ' + item.version,
        state: jobLabel(item.state),
        path: 'chat/job/' + item.jobId,
      })
    }
    if (!response.more) return tasks
  }
}

async function incidents(signal?: AbortSignal): Promise<Pending[]> {
  const notices = await listNotices(signal)
  return notices
    .filter((n) => n.expiresMs > Date.now())
    .map((n) => {
      if (!valid(n.incidentId)) throw new PlatformError(502, 'BAD_RESPONSE')
      return {
        kind: 'incident',
        id: n.incidentId,
        label: '治理事项',
        state: (n.seen ? '已读 · ' : '未读 · ') + noticeStage(n.latest),
        path: 'governance/' + n.incidentId,
        expiresMs: n.expiresMs,
      }
    })
}

async function quotas(): Promise<Pending[]> {
  const requests = await listRequests({ pendingOnly: true })
  return requests
    .filter(
      (item) =>
        item.currentRule === 1 &&
        item.state === 'pending' &&
        item.applicant !== principal.value?.actor &&
        item.expiresMs > Date.now(),
    )
    .map((item) => {
      if (!valid(item.exceptionId)) throw new PlatformError(502, 'BAD_RESPONSE')
      return {
        kind: 'budget',
        id: item.exceptionId,
        label: '额度申请',
        state: '待我审批',
        path: 'quota/' + item.exceptionId,
        expiresMs: item.expiresMs,
      }
    })
}

// Each domain supplies only actions that the current principal may take.
export async function collectPending(signal?: AbortSignal, includeNotices = true) {
  const owner = principal.value
  const groups: [string, Promise<Pending[]>][] = [
    ['岗位待办', pendingStaff(signal)],
    ['业务办理', pendingBusiness(signal)],
  ]
  if (owner && can('jobs.read') && can('notices.tasks')) groups.push(['我的任务', ownTasks(signal)])
  if (includeNotices && can('governance.inspect') && can('notices.list'))
    groups.push(['治理事项', incidents(signal)])
  if (can('budget.decide') && can('budget.requests')) groups.push(['额度审批', quotas()])
  const results = await Promise.allSettled(groups.map(([, request]) => request))
  if (principal.value !== owner || signal?.aborted) throw new PlatformError(409, 'STALE_SCOPE')
  const unavailable: string[] = []
  const visible: Pending[] = []
  results.forEach((result, index) => {
    if (result.status === 'fulfilled') visible.push(...result.value)
    else unavailable.push(groups[index][0])
  })
  const business = new Set(visible.filter((item) => item.kind === 'business').map((item) => item.id))
  const items = visible
    .filter((item) => item.kind !== 'task' || !business.has(item.id))
    .sort((a, b) => (a.expiresMs ?? Number.MAX_SAFE_INTEGER) - (b.expiresMs ?? Number.MAX_SAFE_INTEGER))
  return { items, unavailable }
}
