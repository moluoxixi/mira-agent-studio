import type { ChatRequest, RunEvent } from '@mira/contracts/sessions'
export async function stream(
  user: string,
  req: ChatRequest,
  signal: AbortSignal,
  receive: (event: RunEvent) => void,
) {
  const response = await fetch('/api/run', {
    method: 'POST',
    headers: { Accept: 'text/event-stream', 'Content-Type': 'application/json', 'X-Mira-User': user },
    signal,
    body: JSON.stringify(req),
  })
  if (!response.ok) throw Error((await response.json()).message)
  const sse = response.headers.get('content-type')?.startsWith('text/event-stream')
  const reader = response.body!.pipeThrough(new TextDecoderStream()).getReader()
  let buffer = '',
    finished = false
  try {
    for (;;) {
      const { done, value } = await reader.read()
      if (done) break
      buffer += value
      if (buffer.length > 2_000_000) throw Error('回复过大，请缩小问题范围后再试')
      const events = buffer.split(sse ? /\r?\n\r?\n/ : /\r?\n/)
      buffer = events.pop()!
      for (const line of events) {
        const payload = sse
          ? line
              .split(/\r?\n/)
              .filter((s) => s.startsWith('data:'))
              .map((s) => s.slice(5).trimStart())
              .join('\n')
          : line
        if (!payload) continue
        const event = JSON.parse(payload) as RunEvent
        if (event.type === 'hold') throw Error(event.reason)
        if (event.type === 'error') throw Error(event.message)
        if (event.type === 'done') finished = true
        receive(event)
      }
    }
  } finally {
    if (!finished) await reader.cancel().catch(() => {})
    reader.releaseLock()
  }
  if (!finished) throw Error('运行中断，请重新发送')
}
