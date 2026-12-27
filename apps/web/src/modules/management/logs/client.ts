import { platformApi as paths } from './api.ts'
import { categories, endpoint, rows } from '../governance/public.ts'
import { PlatformError } from '../../../utils/request/platform.ts'

const list = endpoint(paths.list, { items: 'array' })
export async function listAudit(last?: { occurredMs: number; traceId: string }) {
  return rows((await list({ before: last?.occurredMs, after: last?.traceId })).items, {
    occurredMs: 'number',
    action: 'string',
    actor: 'string',
    traceId: 'string',
  })
}

const read = endpoint(paths.read, { items: 'array' })
const report = { items: 'array', exportId: 'string' } as const
const generate = endpoint(paths.export, report)
const receipt = endpoint(paths.exportReceipt, report)

function events(input: unknown[]) {
  const items = rows(input, { traceId: 'string', occurredMs: 'number', category: 'string', state: 'string' })
  if (
    items.length > 100 ||
    new Set(items.map((item) => item.traceId)).size !== items.length ||
    items.some(
      (item) =>
        !/^[a-f0-9]{64}$/.test(item.traceId) ||
        item.occurredMs <= 0 ||
        item.occurredMs > 8640000000000000 ||
        !Object.hasOwn(categories, item.category) ||
        !['open', 'assigned', 'resolved'].includes(item.state),
    )
  )
    throw new PlatformError(502, 'BAD_RESPONSE')
  return items
}

export async function systemLogs(last?: { occurredMs: number; traceId: string }) {
  const items = events((await read({ before: last?.occurredMs, after: last?.traceId })).items)
  let previous = last
  for (const item of items) {
    if (
      previous &&
      (item.occurredMs > previous.occurredMs ||
        (item.occurredMs === previous.occurredMs && item.traceId <= previous.traceId))
    )
      throw new PlatformError(502, 'BAD_RESPONSE')
    previous = item
  }
  return items
}

export async function exportLogs(body: { traceIds: string[] }, requestId: string, lookup: boolean) {
  const data = await (lookup ? receipt : generate)({ traceIds: body.traceIds, requestId })
  const items = events(data.items)
  if (
    !/^[\w-]{1,96}$/.test(data.exportId) ||
    !items.length ||
    items.length !== body.traceIds.length ||
    items.some((item, index) => item.traceId !== body.traceIds[index])
  )
    throw new PlatformError(502, 'BAD_RESPONSE')
  return { exportId: data.exportId, items }
}
