import {
  type Adapter,
  type Connection,
  type Hit,
  type ProviderId,
  ProviderError,
  rejectStatus,
  scoped,
  valid,
} from '@mira/domain/knowledge-providers/contract'
import { filteredRagflow, ragflow } from '@mira/domain/knowledge-providers/ragflow'
import { dify } from '@mira/domain/knowledge-providers/dify'
import { fastgpt } from '@mira/domain/knowledge-providers/fastgpt'
import { knowledgeApi } from './knowledge-api.ts'
import { pagePath, readPage } from '@mira/domain/knowledge-providers/pages'
import { parseStrict } from './strict-json.ts'

export {
  type Connection,
  type Hit,
  type ProviderId,
  ProviderError,
} from '@mira/domain/knowledge-providers/contract'

const installed: Record<ProviderId, Adapter> = { ragflow, dify, fastgpt, 'knowledge-api': knowledgeApi }
const maxBytes = 1024 * 1024

export function packages(): ProviderId[] {
  return ['ragflow', 'dify', 'fastgpt']
}

async function readJson(response: Response): Promise<unknown> {
  if (!response.ok) {
    await response.body?.cancel()
    rejectStatus(response.status)
  }
  valid(response.body)
  const reader = response.body.getReader()
  let size = 0
  const parts: Uint8Array[] = []
  try {
    for (;;) {
      const { value, done } = await reader.read()
      if (done) break
      size += value.byteLength
      if (size > maxBytes) {
        await reader.cancel()
        throw new ProviderError('UPSTREAM_INVALID')
      }
      parts.push(value)
    }
  } finally {
    reader.releaseLock()
  }
  try {
    return parseStrict(
      new TextDecoder('utf-8', { fatal: true, ignoreBOM: true }).decode(Buffer.concat(parts, size)),
    )
  } catch {
    throw new ProviderError('UPSTREAM_INVALID')
  }
}

export async function search(connection: Connection, query: string, signal: AbortSignal): Promise<Hit[]> {
  const { provider } = connection
  if (!Object.hasOwn(installed, provider)) throw new ProviderError('CAPABILITY_UNAVAILABLE')
  return retrieve(installed[provider], connection, query, signal)
}

// A separate entry point prevents a missing filter from becoming a whole-library search.
export async function searchDocuments(
  connection: Connection,
  query: string,
  documentIds: readonly string[],
  signal: AbortSignal,
): Promise<Hit[]> {
  if (connection.provider !== 'ragflow') throw new ProviderError('CAPABILITY_UNAVAILABLE')
  return retrieve(filteredRagflow(documentIds), connection, query, signal)
}

async function retrieve(adapter: Adapter, connection: Connection, query: string, signal: AbortSignal) {
  const data = await request(
    connection,
    adapter.path(connection.dataset),
    signal,
    adapter.request(connection.dataset, query),
  )
  return adapter.read(data, connection.dataset)
}

async function request(connection: Connection, path: string, signal: AbortSignal, payload?: object) {
  const { dataset, url, token, timeoutMs } = connection
  if (typeof dataset !== 'string' || !/^[a-zA-Z0-9_-]{1,96}$/.test(dataset))
    throw new ProviderError('CAPABILITY_UNAVAILABLE')
  // Deployment validates the connector and opts into loopback explicitly. No
  // request can change the approved origin, bind a second dataset or redirect.
  const timeout = AbortSignal.timeout(timeoutMs)
  const stop = AbortSignal.any([signal, timeout])
  try {
    stop.throwIfAborted()
    const response = await fetch(path ? url.replace(/\/+$/, '') + path : url, {
      method: payload ? 'POST' : 'GET',
      redirect: 'error',
      signal: stop,
      headers: {
        Authorization: 'Bearer ' + token,
        'Content-Type': 'application/json',
        'Accept-Encoding': 'identity',
      },
      body: payload ? JSON.stringify(payload) : undefined,
    })
    const body = await readJson(response)
    stop.throwIfAborted()
    return scoped(body, dataset)
  } catch (err) {
    if (err instanceof ProviderError) throw err
    // Fetch and cancellation reasons can include URLs and credentials.
    throw new ProviderError(timeout.aborted ? 'UPSTREAM_TIMEOUT' : 'CAPABILITY_UNAVAILABLE')
  }
}

export async function browsePage(
  connection: Connection,
  signal: AbortSignal,
  page: number,
  documentId?: string,
) {
  const response = await request(connection, pagePath(connection, page, documentId), signal)
  return readPage(connection, response, page, documentId)
}

// Reachability and protocol only. Source identity and permission evidence are
// checked by the caller both before dispatch and before accepting the result.
export async function probe(connection: Connection, signal: AbortSignal): Promise<void> {
  await search(connection, 'mira-connectivity-probe', signal)
}
