import { setTimeout as pause } from 'node:timers/promises'
import { isProgressPage, type ProgressPage } from '@mira/contracts/jobs/platform'
import { Failure } from '../modules/core/public.ts'

function cursor(request: Request, query: string) {
  if (query && !/^\?after_seq=[0-9]{1,16}$/.test(query)) throw Failure.invalid()
  const value = request.headers.get('last-event-id') ?? (query ? query.substring(11) : '0')
  if (!/^[0-9]{1,16}$/.test(value) || !Number.isSafeInteger(Number(value))) throw Failure.invalid()
  return Number(value)
}

export async function jobEvents(
  request: Request,
  id: string,
  query: string,
  read: (after: number, options: object) => Promise<object>,
) {
  let after = cursor(request, query)
  let snapshot = 0,
    attempt = ''
  const stateOnly = request.headers.get('X-Mira-Progress') === 'state'
  const page = async () => {
    const options = stateOnly
      ? { stateOnly }
      : attempt
        ? { seenAttempt: attempt, seenUpdatedMs: snapshot }
        : {}
    const value = (await read(after, options)) as ProgressPage
    if (!isProgressPage(value, id, after)) throw Failure.unavailable()
    return value
  }
  let current: ProgressPage | undefined = await page()
  if (
    !request.headers
      .get('accept')
      ?.split(',')
      .some((x) => x.split(';')[0].trim().toLowerCase() === 'text/event-stream')
  )
    return Response.json(current)

  const cancelled = new AbortController()
  const signal = AbortSignal.any([cancelled.signal, request.signal])
  const encoder = new TextEncoder()
  const body = new ReadableStream<Uint8Array>({
    async pull(controller) {
      try {
        if (!current) {
          await pause(500, null, { signal })
          current = await page()
        }
        let data = ''
        if (current.reset) {
          after = current.lastSeq
          data = 'id: ' + after + '\nevent: reset\ndata: ' + JSON.stringify(current.snapshot) + '\n\n'
        }
        for (const event of current.items) {
          after = event.seq
          data += 'id: ' + after + '\nevent: ' + event.type + '\ndata: ' + JSON.stringify(event) + '\n\n'
        }
        const answer = current.answer
        if (answer && (answer.attemptId !== attempt || answer.updatedMs > snapshot)) {
          data += 'event: answer\ndata: ' + JSON.stringify(answer) + '\n\n'
          attempt = answer.attemptId
          snapshot = answer.updatedMs
        }
        if (signal.aborted) return
        controller.enqueue(encoder.encode(data || ': keep-alive\n\n'))
        if (current.terminal && after >= current.lastSeq) controller.close()
        current = undefined
      } catch {
        if (!cancelled.signal.aborted) controller.close()
      }
    },
    cancel() {
      cancelled.abort()
    },
  })
  return new Response(body, {
    headers: {
      'Content-Type': 'text/event-stream; charset=utf-8',
      'X-Accel-Buffering': 'no',
    },
  })
}
