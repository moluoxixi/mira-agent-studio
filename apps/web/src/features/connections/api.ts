import { api, act, attempt, toast } from '../../app/studio'
import type { Connector } from '@mira/contracts/connections'
import type { Action } from '@mira/domain/types'

export function connectionsFor(destination: string, viaPlatform: boolean) {
  async function load() {
    const next = await attempt(() =>
      api<{ connections: Connector[]; targets: string[]; name?: string; defaultModel?: string }>(
        viaPlatform ? 'platform' : 'connections',
        { team: destination, op: viaPlatform ? 'connections' : 'list' },
      ),
    )
    return next
  }
  async function change(params: Action, msg: string) {
    if (!viaPlatform) return act(params, msg)
    const ok = await attempt(() => api('platform', { ...params, team: destination }))
    if (ok) toast(msg)
    return ok
  }

  function probe(id: string) {
    return attempt(() => api<{ message: string }>('connections', { op: 'test', team: destination, id }))
  }
  return { load, change, probe }
}
