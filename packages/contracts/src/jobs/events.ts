import type { TurnStatus } from '../jobs.ts'
import type { StageStatus } from '../execution.ts'
import type { OperationState } from '../operations.ts'

export type JobEventKind =
  | 'done'
  | 'tool'
  | 'model'
  | 'created'
  | 'scheduled'
  | 'queued'
  | 'started'
  | 'run'
  | 'child'
  | 'modelResult'
  | 'delegation'
  | 'context'
  | 'text'
  | 'approval'
  | 'approved'
  | 'reassigned'
  | 'interrupted'
  | 'rejected'
  | 'paused'
  | 'input'
  | 'feedback'
  | 'resumed'
  | 'retried'
  | 'file'
  | 'receipt'
  | 'reconciled'
  | 'workspace'
  | 'workspaceFailed'
  | 'released'
  | 'cleanup'
  | 'cancelled'
  | 'error'
  | 'progress'
  | 'takeover'
// Metadata only. Resolve content through the current, authorised job projection.
export type JobEvent = {
  id: string
  job: string
  session: string
  seq: number
  at: number
  attempt: number
  type: JobEventKind
  status: TurnStatus
  run?: string
  parent?: string
  step?: string
  state?: StageStatus | OperationState | 'failed'
  activity?: import('../sessions.ts').Activity
  chars?: number
  tokens?: number
}
export type EventPage = {
  delivery?: Delivery
  events: JobEvent[]
  oldest: number
  head: number
  next: number
  reset: boolean
  more: boolean
  status: TurnStatus
}
export type AnswerFrame = { attempt: number; offset: number; text: string; updated: number }
export type DeliveryState = 'sending' | 'done' | 'waiting' | 'query' | 'blocked' | 'manual'
export type Delivery = { id: string; state: DeliveryState; tries: number; due: number; updated: number }

export type Frames = {
  job: JobEvent
  answer: AnswerFrame
  reset: Pick<EventPage, 'oldest' | 'head'>
  end: Pick<EventPage, 'head' | 'status'>
  revoked: Record<string, never>
}

export function parseCursor(raw: string): number | undefined {
  if (!/^(0|[1-9][0-9]{0,15})$/.test(raw)) return
  const value = Number(raw)
  return Number.isSafeInteger(value) ? value : undefined
}

export function encodeFrame<T extends keyof Frames>(name: T, data: Frames[T], seq?: number) {
  return (
    (seq === undefined ? '' : 'id: ' + seq + '\n') +
    'event: ' +
    name +
    '\ndata: ' +
    JSON.stringify(data) +
    '\n\n'
  )
}

type Frame = { [K in keyof Frames]: { name: K; data: Frames[K] } }[keyof Frames]

// Ignore comments and future event kinds. Do not let incomplete cursors advance a subscription.
export function decodeFrame(part: string): Frame | undefined {
  const lines = part.split(/\r?\n/)
  const name = lines
    .find((l) => l.startsWith('event:'))
    ?.slice(6)
    .trim()
  if (!name || !['job', 'answer', 'end', 'reset', 'revoked'].includes(name)) return
  const data = JSON.parse(
    lines
      .filter((l) => l.startsWith('data:'))
      .map((l) => l.slice(5))
      .join('\n'),
  )
  if (!data || typeof data !== 'object' || Array.isArray(data)) throw Error('invalid event data')
  if (name === 'job') {
    const id = lines
      .find((l) => l.startsWith('id:'))
      ?.slice(3)
      .trim()
    if (
      typeof data.job !== 'string' ||
      !data.job ||
      !Number.isSafeInteger(data.seq) ||
      data.seq <= 0 ||
      (id !== undefined && parseCursor(id) !== data.seq)
    )
      throw Error('invalid job cursor')
  }
  if (name === 'reset' && (!Number.isSafeInteger(data.oldest) || data.oldest < 0))
    throw Error('invalid reset cursor')
  if (name === 'answer' && typeof data.text !== 'string') throw Error('invalid answer')
  return { name, data } as Frame
}
