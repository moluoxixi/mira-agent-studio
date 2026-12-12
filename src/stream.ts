import type { ResourceFile } from '../shared/web'
import type { ChatRequest } from '../shared/types'
import { state } from './studio'

type Event =
  | { type: 'start'; id: string }
  | { type: 'queued'; ahead: number }
  | {
      type: 'context'
      skills: string[]
      sources: string[]
      evidence?: ResourceFile[]
      collaborators?: ResourceFile[]
    }
  | { type: 'delegate'; name: string; id: string }
  | { type: 'text'; text: string }
  | { type: 'done'; text: string; tokens: number; ms: number; thread?: string; passed?: boolean }
  | { type: 'error'; message: string }

export async function stream(req: ChatRequest, signal: AbortSignal, receive: (event: Event) => void) {
  const response = await fetch('/api/run', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json', 'X-Mira-User': state.value.me.id },
    signal,
    body: JSON.stringify(req),
  })
  if (!response.ok) throw Error((await response.json()).message)
  const reader = response.body!.pipeThrough(new TextDecoderStream()).getReader()
  let buffer = '',
    finished = false
  try {
    for (;;) {
      const { done, value } = await reader.read()
      if (done) break
      buffer += value
      const events = buffer.split('\n')
      buffer = events.pop()!
      for (const line of events) {
        const event = JSON.parse(line) as Event
        if (event.type === 'error') throw Error(event.message)
        if (event.type === 'done') finished = true
        receive(event)
      }
    }
  } finally {
    reader.releaseLock()
  }
  if (!finished) throw Error('运行中断，请重新发送')
}
