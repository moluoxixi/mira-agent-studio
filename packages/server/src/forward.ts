import { basic } from './authority.ts'

// A single drain is active per worker. The caller owns the durable cursor.
// An acknowledgement lost after commit is safe to redeliver.
export function forward(work: () => Promise<void>, enabled: boolean) {
  let pending: Promise<void> | undefined
  const tick = () => {
    if (pending) return
    pending = work()
      .catch(() => {})
      .finally(() => {
        pending = undefined
      })
  }
  const timer = enabled ? setInterval(tick, 500).unref() : null
  if (enabled) tick()
  return async () => {
    if (timer) clearInterval(timer)
    await pending
  }
}
export async function deliver(
  target: string,
  client: string,
  key: string,
  body: Record<string, unknown> & { eventId: string },
) {
  const response = await fetch(target, {
    method: 'POST',
    redirect: 'error',
    signal: AbortSignal.timeout(2000),
    headers: { 'content-type': 'application/json', authorization: basic(client, key) },
    body: JSON.stringify(body),
  })
  return response.ok && ((await response.json()) as { eventId?: string }).eventId === body.eventId
}
