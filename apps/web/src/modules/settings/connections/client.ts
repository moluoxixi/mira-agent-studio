import { requestPlatform, requestConnections } from './api'
import type { Connector } from '@mira/contracts/connections'
import type { Action } from '@mira/domain/types'

export function connectionsFor(destination: string, viaPlatform: boolean) {
  function load() {
    const request = viaPlatform ? requestPlatform : requestConnections
    return request<{ connections: Connector[]; targets: string[]; name?: string; defaultModel?: string }>({
      team: destination,
      op: viaPlatform ? 'connections' : 'list',
    })
  }
  function changePlatform(params: Action) {
    return requestPlatform({ ...params, team: destination })
  }

  function probe(id: string) {
    return requestConnections<{ message: string }>({ op: 'test', team: destination, id })
  }
  return { load, changePlatform, probe }
}

import { connectionPath } from './api.ts'
import { post, requestId, PlatformError } from '../../../utils/request/platform.ts'
import type { ConnectionCatalog, GrantKey } from './grants.ts'
export type Impact = { id: string; version: number; connectionRevision: number; state: string }
export async function listConnections() {
  const data = await post<ConnectionCatalog>(connectionPath + 'list')
  if (
    !Array.isArray(data.items) ||
    !data.items.every((row) => row?.id && Number.isInteger(row.version) && row.revision >= row.version) ||
    !Array.isArray(data.grants) ||
    !Array.isArray(data.targets)
  )
    throw new PlatformError(502, 'BAD_RESPONSE')
  return data
}
export async function inspectConnection(id: string) {
  const result = await post<{ items: Impact[] }>(connectionPath + 'impact', { id })
  if (!Array.isArray(result.items)) throw new PlatformError(502, 'BAD_RESPONSE')
  return result.items
}
type Change =
  | { id: string; expectedRevision: number; ref?: string }
  | (GrantKey & { expectedRevision: number; expiresMs?: number })
export async function changeConnection(
  action: 'register' | 'rotate' | 'disable' | 'grant' | 'revoke',
  input: Change,
) {
  const payload: Partial<GrantKey> & { expectedRevision: number; requestId: string } = {
    ...input,
    requestId: requestId(),
  }
  if (payload.agentId === '') delete payload.agentId
  const value = await post<{ id: string; revision: number; state?: string }>(connectionPath + action, payload)
  if (value.id !== input.id || value.revision !== input.expectedRevision + 1)
    throw new PlatformError(502, 'BAD_RESPONSE')
  return value
}
