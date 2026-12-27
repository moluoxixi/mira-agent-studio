import { can, PlatformError, post, principal } from '../../../utils/request/platform.ts'
import { receiptPaths } from './api.ts'
import { businessSummaryLabel } from './enterprise.ts'

const states: Record<string, string> = {
  waiting: '待填写办理内容',
  confirm: '待本人确认',
  ready: '待发送',
  interaction_required: '待本人授权',
  enterprise_pending: '等待企业处理',
  unknown: '结果待核对',
  receipt: '已收到回执，待办结',
  failed: '待核对原单',
}

export async function pendingBusiness(signal?: AbortSignal) {
  if (!principal.value?.space || !can('enterprise.receipt') || !can('jobs.read')) return []
  type Item = { jobId: string; tool: string; state: string }
  const data = await post<{ items: Item[] }>(receiptPaths.todo, {}, signal).catch((error) => {
    if (error instanceof PlatformError && error.code === 'CAPABILITY_UNAVAILABLE') return { items: [] }
    throw error
  })
  if (!Array.isArray(data.items)) throw new PlatformError(502, 'BAD_RESPONSE')
  return data.items.map((item) => {
    const label = businessSummaryLabel(item?.tool)
    if (
      !item ||
      typeof item.jobId !== 'string' ||
      !/^[\w-]{1,96}$/.test(item.jobId) ||
      !Object.hasOwn(states, item.state) ||
      Object.hasOwn(item, 'registration') ||
      !label
    )
      throw new PlatformError(502, 'BAD_RESPONSE')
    return {
      kind: 'business' as const,
      id: item.jobId,
      label,
      state: states[item.state],
      path: 'business/' + item.jobId,
    }
  })
}
