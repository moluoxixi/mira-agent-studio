import { platformApi as paths } from './api.ts'
import { endpoint, rows } from '../../management/governance/public.ts'
import { PlatformError } from '../../../utils/request/platform.ts'

const list = endpoint(paths.list, { items: 'array' })
const receipt = { deliveryId: 'string', state: 'string', deliveredMs: 'number' } as const
const configuration = { channel: 'string', enabled: 'boolean', revision: 'number' } as const
export const settings = endpoint(paths.settings, {
  enabled: 'number',
  consent: 'number',
  revision: 'number',
  consentRevision: 'number',
})
export const changeRoute = endpoint(paths.route, configuration)
export const changeConsent = endpoint(paths.consent, configuration)
export const openNotice = endpoint(paths.open, { incidentId: 'string', revision: 'number' })
export const sendNotice = endpoint(paths.send, receipt)
export const receiptStatus = endpoint(paths.receipt, receipt)
const notice = {
  noticeId: 'string',
  incidentId: 'string',
  latest: 'string?',
  revision: 'number',
  createdMs: 'number',
  expiresMs: 'number',
  seen: 'number',
} as const
export function noticeStage(latest?: string) {
  switch (latest) {
    case 'reviewed':
      return '已复核 · 待决定'
    case 'remediated':
      return '已修复 · 待独立复核'
    case 'restored':
      return '已恢复 · 待结案'
    case 'follow_up':
      return '跟进中'
    case 'assigned':
      return '已交接 · 待处理'
    default:
      return '待处理'
  }
}
export async function listNotices(signal?: AbortSignal) {
  const records = rows([], notice)
  const ids = new Set<string>()
  for (;;) {
    const last = records.at(-1)
    const cursor = last ? { before: last.createdMs, after: last.noticeId } : {}
    const page = rows((await list(cursor, signal)).items, notice)
    if (page.length > 100) throw new PlatformError(502, 'BAD_RESPONSE')
    for (const row of page) {
      const previous = records.at(-1)
      if (
        !/^[\w-]{1,96}$/.test(row.noticeId) ||
        !/^[\w-]{1,96}$/.test(row.incidentId) ||
        row.revision < 1 ||
        row.createdMs < 1 ||
        row.expiresMs <= row.createdMs ||
        ![0, 1].includes(row.seen) ||
        ids.has(row.noticeId) ||
        (previous &&
          (row.createdMs > previous.createdMs ||
            (row.createdMs === previous.createdMs && row.noticeId <= previous.noticeId)))
      )
        throw new PlatformError(502, 'BAD_RESPONSE')
      records.push(row)
      ids.add(row.noticeId)
    }
    if (page.length < 100) return records
  }
}

const external = { deliveryId: 'string', state: 'string', deliveredMs: 'number?' } as const
const checkExternal = endpoint(paths.receipt, external)
const sendExternal = endpoint(paths.send, external)
const options = endpoint(paths.settings, {
  available: 'boolean',
  enabled: 'boolean',
  consent: 'boolean',
  revision: 'number',
  consentRevision: 'number',
  expiresMs: 'number',
})
export const externalSettings = () => options({ channel: 'enterprise' })
function validReceipt(data: Awaited<ReturnType<typeof checkExternal>>) {
  if (
    !/^[\w-]{1,96}$/.test(data.deliveryId) ||
    !['delivered', 'declined', 'missing', 'sending', 'prepared', 'unknown'].includes(data.state) ||
    (data.state === 'delivered') !== (data.deliveredMs != null) ||
    (data.deliveredMs ?? 1) <= 0
  )
    throw new PlatformError(502, 'BAD_RESPONSE')
  return data
}
export async function externalReceipt(noticeId: string) {
  return validReceipt(await checkExternal({ channel: 'enterprise', noticeId }))
}
export async function externalSend(input: object) {
  return validReceipt(await sendExternal({ ...input, channel: 'enterprise' }))
}
