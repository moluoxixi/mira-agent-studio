import type { Agent } from '@mira/domain/types'
import { clone } from '../../../utils/clone'
import { ui } from '../../../composables/useUi'
import { go } from '../../../router/navigation'
export function duplicate(agent: Agent) {
  ui.copy = { ...clone(agent.draft), name: agent.draft.name.slice(0, 30) + ' 副本' }
  go('edit/new')
}
