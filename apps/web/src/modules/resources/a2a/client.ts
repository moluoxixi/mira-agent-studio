import type { ResourceCommand } from '@mira/contracts/operations'
import { post, PlatformError, requestId } from '../../../utils/request/platform.ts'
import type { ConnectionCatalog, Connection } from '../../settings/connections/public.ts'
import { a2aPath } from './api.ts'

type LocalCard = {
  basisId: string
  agentId: string
  title: string
  version: number
  fields: string[]
  expiresMs: number
}
export type RemoteCard = {
  cardId: string
  name: string
  version: string
  connectionId: string
  connectionRevision: number
}
export type Review = { name: string; version: string; digest: string; endpoint: string }
export type Delegation = {
  delegationId: string
  messageId: string
  cardId: string
  state: string
  revision: number
  createdMs: number
  remoteTask?: string
  result?: string
}
type Cursor = { pending: boolean; createdMs: number; delegationId: string }
export type Directory = { local: LocalCard[]; remote: RemoteCard[]; history: Delegation[]; next?: Cursor }

const pending = (row: Delegation) => ['sending', 'unknown', 'cancel_pending'].includes(row.state)
export function unresolved(history: Delegation[], cardId: string) {
  return history.find((row) => row.cardId === cardId && pending(row))
}

export const labels: Record<string, string> = {
  sending: '等待受理',
  unknown: '待核对',
  working: '处理中',
  waiting: '等待补充',
  cancel_pending: '取消待确认',
  cancelled: '已取消',
  done: '已完成',
  failed: '处理失败',
}
function bad(): never {
  throw new PlatformError(502, 'BAD_RESPONSE')
}
const key = (input: unknown) => typeof input === 'string' && /^[A-Za-z0-9_-]{1,96}$/.test(input)
const validText = (input: unknown) => typeof input === 'string' && !!input.trim()
const positive = (input: number) => Number.isSafeInteger(input) && input > 0

export function eligibleConnections(data: ConnectionCatalog, space: string, at = Date.now()) {
  return data.items.filter(
    (c) =>
      c.kind === 'a2a' &&
      c.state === 'active' &&
      data.grants.some(
        (g) =>
          g.id === c.id &&
          g.version === c.version &&
          g.purpose === 'a2a' &&
          g.agentId === '' &&
          g.target === space &&
          g.state === 'active' &&
          g.expiresMs > at,
      ),
  )
}

function checked(
  row: Delegation,
  prior?: Pick<Delegation, 'cardId' | 'messageId'> & { delegationId?: string; revision?: number },
) {
  if (
    !row ||
    !key(row.delegationId) ||
    !key(row.messageId) ||
    !key(row.cardId) ||
    !Object.hasOwn(labels, row.state) ||
    !Number.isSafeInteger(row.revision) ||
    row.revision < 0 ||
    !positive(row.createdMs) ||
    (row.remoteTask !== undefined && !key(row.remoteTask)) ||
    (row.result !== undefined && (row.state !== 'done' || !validText(row.result)))
  )
    bad()
  if (
    prior &&
    (prior.cardId !== row.cardId ||
      prior.messageId !== row.messageId ||
      (prior.delegationId && prior.delegationId !== row.delegationId) ||
      row.revision < (prior.revision ?? 0))
  )
    bad()
  return row
}

export function summarize(row: Delegation): Delegation {
  const { delegationId, messageId, cardId, state, revision, createdMs } = checked(row)
  return { delegationId, messageId, cardId, state, revision, createdMs }
}

export async function directory(query?: Cursor | { cardId: string; messageId: string }): Promise<Directory> {
  const data = await post<Directory>(a2aPath.cards, query)
  if (!Array.isArray(data.local) || !Array.isArray(data.remote) || !Array.isArray(data.history)) bad()
  for (const item of data.local) {
    if (
      !key(item?.agentId) ||
      !key(item.basisId) ||
      !positive(item.version) ||
      !Array.isArray(item.fields) ||
      !validText(item.title)
    )
      bad()
  }
  for (const item of data.remote) {
    if (
      !key(item?.cardId) ||
      !key(item.connectionId) ||
      !positive(item.connectionRevision) ||
      !validText(item.name) ||
      !validText(item.version)
    )
      bad()
  }
  const history = data.history.map(summarize)
  const last = history.at(-1)
  if (
    data.next !== undefined &&
    (!last ||
      !data.next ||
      data.next.delegationId !== last.delegationId ||
      data.next.createdMs !== last.createdMs ||
      data.next.pending !== pending(last))
  )
    bad()
  return { ...data, history }
}

export async function moreHistory(current: Directory): Promise<Directory> {
  if (!current.next) return current
  const page = await directory(current.next)
  const visible = new Set(page.remote.map((row) => row.cardId))
  const merged = new Map(
    current.history.filter((row) => visible.has(row.cardId)).map((row) => [row.delegationId, row]),
  )
  for (const row of page.history) merged.set(row.delegationId, row)
  return { ...page, history: [...merged.values()] }
}

export async function findOriginal(cardId: string, messageId: string) {
  const { history, next } = await directory({ cardId, messageId })
  const row = history[0]
  if (next || history.length > 1 || (row && (row.cardId !== cardId || row.messageId !== messageId))) bad()
  return row
}
export async function reviewCard({ id, version }: Connection) {
  const card = await post<Review>(a2aPath.inspect, { id, version })
  if (
    !validText(card.name) ||
    !validText(card.version) ||
    !/^[a-f0-9]{64}$/.test(card.digest) ||
    !URL.canParse(card.endpoint)
  )
    bad()
  const url = new URL(card.endpoint)
  if (
    url.username ||
    url.password ||
    url.pathname !== '/rpc' ||
    url.search ||
    url.hash ||
    (url.protocol !== 'https:' &&
      !(url.protocol === 'http:' && ['127.0.0.1', '[::1]', 'localhost'].includes(url.hostname)))
  )
    bad()
  return card
}
export async function bindCard(command: ResourceCommand, { id, version }: Connection, review: Review) {
  const row = await post<{ cardId: string; digest: string }>(a2aPath.bind, {
    id,
    version,
    digest: review.digest,
    ...command,
    expectedRevision: 0,
  })
  if (!key(row.cardId) || row.digest !== review.digest) bad()
  return row.cardId
}
export async function readDelegation(row: Delegation) {
  return checked(await post<Delegation>(a2aPath.read, { delegationId: row.delegationId }), row)
}

// After dispatch only locate the original message. An unconfirmed lookup cannot send a fresh request.
export function openMessage({ cardId }: RemoteCard, text: string, messageId: string = requestId()) {
  let dispatched = false
  return async (requestId: string) => {
    if (!dispatched) {
      dispatched = true
      return checked(await post<Delegation>(a2aPath.send, { requestId, messageId, cardId, text }), {
        messageId,
        cardId,
      })
    }
    const row = await findOriginal(cardId, messageId)
    if (!row) throw new PlatformError(503, 'DELIVERY_UNKNOWN')
    return readDelegation(row)
  }
}

export function cancelDelegation(row: Delegation) {
  let requested = false
  return async (requestId: string) => {
    if (requested) return readDelegation(row)
    requested = true
    return checked(
      await post<Delegation>(a2aPath.cancel, {
        delegationId: row.delegationId,
        expectedRevision: row.revision,
        requestId,
      }),
      row,
    )
  }
}
