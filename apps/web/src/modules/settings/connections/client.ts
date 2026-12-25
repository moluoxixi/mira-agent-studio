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
