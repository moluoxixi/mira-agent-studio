import { decodeFrame, type JobEvent, type EventPage, type AnswerFrame } from '@mira/contracts/jobs/events'

export function eventUrl(team: string, job: string, after: number) {
  return (
    '/api/jobs/' + encodeURIComponent(team) + '/' + encodeURIComponent(job) + '/events?after_seq=' + after
  )
}
export async function historyPage(
  team: string,
  job: string,
  user: string,
  after: number,
  signal: AbortSignal,
): Promise<EventPage> {
  const res = await fetch(eventUrl(team, job, after) + '&limit=100', {
    signal,
    headers: { 'X-Mira-User': user },
  })
  if (!res.ok) throw Error('暂时无法查看进度，请刷新任务并核对权限。')
  return res.json()
}
type Receiver = {
  event: (e: JobEvent) => void
  answer: (a: AnswerFrame) => void
  reset: () => void
  online: () => void
  revoked: () => void
  end: () => void
}
// Hand off only complete SSE frames. Keep the committed cursor across retries,
// including when a connection disappears in the middle of a UTF-8 character.
export async function followJob(
  team: string,
  job: string,
  user: string,
  after: number,
  signal: AbortSignal,
  receive: Receiver,
) {
  const session = new AbortController()
  const opening = setTimeout(() => session.abort(), 12000)
  const response = await fetch(eventUrl(team, job, after), {
    headers: {
      Accept: 'text/event-stream',
      'X-Mira-User': user,
      ...(after ? { 'Last-Event-ID': String(after) } : {}),
    },
    signal: AbortSignal.any([signal, session.signal]),
  }).finally(() => clearTimeout(opening))
  if ([401, 403, 404, 409].includes(response.status)) {
    session.abort()
    return receive.revoked()
  }
  if (
    !response.ok ||
    !response.body ||
    !response.headers.get('content-type')?.startsWith('text/event-stream')
  ) {
    session.abort()
    throw Error('进度订阅不可用')
  }
  const reader = response.body.pipeThrough(new TextDecoderStream()).getReader()
  let buffer = ''
  let idle: ReturnType<typeof setTimeout> | undefined
  receive.online()
  try {
    while (!signal.aborted) {
      idle = setTimeout(() => {
        void reader.cancel().catch(() => {})
      }, 25000)
      const { value, done } = await reader.read()
      clearTimeout(idle)
      if (done) break
      buffer += value
      const frames = buffer.split(/\r?\n\r?\n/)
      buffer = frames.pop()!
      if (buffer.length > 2_000_000) throw Error('进度消息过大')
      for (const part of frames) {
        if (signal.aborted) return
        const frame = decodeFrame(part)
        if (!frame) continue
        const { name, data } = frame
        if (name === 'revoked') return receive.revoked()
        if (name === 'end') return receive.end()
        if (name === 'reset') {
          after = Math.max(0, data.oldest - 1)
          receive.reset()
        }
        if (name === 'job') {
          if (data.job !== job || data.seq <= after) continue
          if (data.seq !== after + 1) throw Error('需要补读任务进度')
          receive.event(data)
          after = data.seq
        }
        if (name === 'answer') receive.answer(data)
      }
    }
    if (!signal.aborted) throw Error('进度连接中断')
  } finally {
    clearTimeout(idle)
    session.abort()
    await reader.cancel().catch(() => {})
    reader.releaseLock()
  }
}
