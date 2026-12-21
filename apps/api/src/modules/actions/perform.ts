import type { Action } from '@mira/domain/types'
import type { Store } from '../../infrastructure/storage/store.ts'
import type { DiscoverService } from '../mcp/public.ts'
import { sourceForInstall } from '../catalog/public.ts'
import { text, allow, AppError } from '@mira/runner/guards'

// Network discovery runs before the transaction. Store.execute reloads membership
// and rechecks the grants against the current workspace before committing.
export async function performAction(
  store: Store,
  user: string,
  input: Action,
  login: string,
  discover: DiscoverService,
) {
  const op = text(input.op)
  let found
  let source = input.source
  if (op === 'catalog.install') {
    const { team, me } = store.space(user, input.team)
    source = sourceForInstall(store, team, me, input.id)
  }
  if (op === 'service.add' || op === 'service.sync' || (op === 'catalog.install' && source)) {
    const { me } = store.space(user, input.team)
    allow(me.role === 'owner')
    try {
      found = await discover(
        input.team,
        text(source),
        store.registry.get(input.team, source),
        store.identity(user, input.team, undefined, login),
      )
    } catch (e) {
      if (e instanceof AppError) throw e
      throw new AppError('MCP 连接失败，请确认地址、授权和服务状态')
    }
  }

  return store.execute(user, input, found, login)
}
