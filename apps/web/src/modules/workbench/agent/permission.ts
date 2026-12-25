import { computed } from 'vue'
import { liveOf, type Agent } from '@mira/domain/types'
import { team, state } from '../../../composables/useSession.ts'
import type { RouteContext } from '../../../router/routes'
export const canEdit = ({ edit, active, path }: RouteContext) =>
  edit && (!!active || path.split('/')[1] === 'new')
export const canUse = ({ active }: RouteContext) => !!active?.live
export function canUseAgent(a: Agent) {
  const r = liveOf(a),
    user = state.value.me.id
  return (
    !!r &&
    (state.value.role === 'member' ||
      a.owner === user ||
      (!a.revoked?.includes(user) && (r.audience === 'team' || r.members.includes(user))))
  )
}
export const online = computed(() => team.value.agents.filter(canUseAgent))
