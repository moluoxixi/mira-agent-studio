import { PlatformError, post } from '../../../utils/request/platform.ts'
import { jobEndpoints } from './api.ts'

type State = 'none' | 'waiting' | 'available' | 'blocked' | 'revoked'
export type Delivery = { revision: number; allowed: boolean; recipient?: string; state: State }
export type Change = { requestId: string; jobId: string; expectedRevision: number; recipient: string | null }
export type Received = { deliveryId: string; completedMs: number }

const invalid = (): never => {
  throw new PlatformError(502, 'BAD_RESPONSE')
}
const valid = (value: unknown): value is string => typeof value === 'string' && /^[\w-]{1,96}$/.test(value)

export async function deliveryStatus(jobId: string): Promise<Delivery> {
  const row = await post<Delivery>(jobEndpoints.delivery, { jobId })
  const active = ['waiting', 'available'].includes(row.state)
  if (
    !['none', 'waiting', 'available', 'blocked', 'revoked'].includes(row.state) ||
    typeof row.allowed !== 'boolean' ||
    !Number.isSafeInteger(row.revision) ||
    row.revision < 0 ||
    (row.state === 'none') !== (row.revision === 0) ||
    (active ? !row.allowed || !valid(row.recipient) : row.recipient !== undefined)
  )
    return invalid()
  return {
    state: row.state,
    allowed: row.allowed,
    revision: row.revision,
    ...(active ? { recipient: row.recipient } : {}),
  }
}
export async function changeDelivery(input: Change) {
  const result = await post<{ revision: number }>(jobEndpoints.deliver, input)
  if (result.revision !== input.expectedRevision + 1) return invalid()
  return result
}
export async function receivedPage(after?: string) {
  const page = await post<{ items: Received[]; more: boolean }>(jobEndpoints.inbox, { after })
  if (
    !Array.isArray(page.items) ||
    page.items.length > 50 ||
    typeof page.more !== 'boolean' ||
    (page.more && page.items.length !== 50)
  )
    return invalid()
  let previous = after ?? ''
  const items = page.items.map((row) => {
    if (
      !row ||
      !valid(row.deliveryId) ||
      row.deliveryId <= previous ||
      !Number.isSafeInteger(row.completedMs) ||
      row.completedMs < 1
    )
      return invalid()
    previous = row.deliveryId
    return { deliveryId: row.deliveryId, completedMs: row.completedMs }
  })
  return { items, more: page.more }
}
export async function receiveAnswer(deliveryId: string) {
  const result = await post<{ deliveryId: string; text: string }>(jobEndpoints.receive, { deliveryId })
  if (result.deliveryId !== deliveryId || typeof result.text !== 'string') return invalid()
  return result.text
}
