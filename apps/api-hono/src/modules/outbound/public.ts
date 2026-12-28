import { Failure, parseObject } from '../core/public.ts'

// Only accept targets resolved from the installation. Responses cannot change the destination.
export async function fetchObject(
  url: string,
  token: string,
  timeoutMs: number,
  input?: object,
  protocol?: 'a2a',
) {
  const signal = AbortSignal.timeout(timeoutMs)
  try {
    const response = await fetch(url, {
      method: input ? 'POST' : 'GET',
      redirect: 'error',
      signal,
      headers: {
        Authorization: 'Bearer ' + token,
        'Content-Type': 'application/json',
        'Accept-Encoding': 'identity',
        ...(protocol === 'a2a' ? { 'A2A-Version': '1.0', Accept: 'application/json' } : {}),
      },
      body: input ? JSON.stringify(input) : undefined,
    })
    if (response.status !== 200) {
      await response.body?.cancel()
      throw Failure.fromUpstream(response.status)
    }
    return await readBoundedObject(response, signal)
  } catch (error) {
    if (error instanceof Failure) throw error
    throw signal.aborted ? Failure.fromUpstream(504) : Failure.unavailable()
  }
}

export async function readBoundedObject(response: Response, signal: AbortSignal) {
  const limit = 1_048_576
  if (!response.body || Number(response.headers.get('content-length')) > limit) {
    await response.body?.cancel()
    throw Failure.malformed()
  }
  const parts: Uint8Array[] = []
  let size = 0
  const reader = response.body.getReader()
  try {
    for (;;) {
      const { done, value } = await reader.read()
      if (done) break
      size += value.byteLength
      if (size > limit) throw Failure.malformed()
      parts.push(value)
    }
  } finally {
    await reader.cancel().catch(() => {})
    reader.releaseLock()
  }
  signal.throwIfAborted()
  try {
    return parseObject(Buffer.concat(parts, size))
  } catch {
    throw Failure.malformed()
  }
}
