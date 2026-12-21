import type { Agent } from '@mira/domain/types'
import { act } from '../../app/studio'
export function withdrawAgent(a: Agent) {
  return act(
    {
      op: a.live ? 'agent.offline' : 'agent.delete',
      id: a.id,
      rev: a.rev,
      releaseRev: a.releaseRev ?? 0,
    },
    a.live ? '已下架' : '已删除草稿',
  )
}
