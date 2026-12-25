import { operations } from './api'
import type { Agent } from '@mira/domain/types'
import { act } from '../../../composables/useWorkspace'
export function withdrawAgent(a: Agent) {
  return act({
    op: a.live ? operations.offline : operations.remove,
    id: a.id,
    rev: a.rev,
    releaseRev: a.releaseRev ?? 0,
  })
}
