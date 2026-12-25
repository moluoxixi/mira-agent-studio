import { attempt, ui, toast } from '../../../composables/useUi'
import { team, state } from '../../../composables/useSession'
import type { Action } from '@mira/domain/types'
import { staffApi } from './client'

export async function save(x: Action, message: string) {
  if (ui.pending) return
  const id = team.value.id,
    user = state.value.me.id
  return attempt(async () => {
    const result = await staffApi(id, user).save(x)
    if (team.value.id !== id || user !== state.value.me.id) return
    toast(message)
    return result.id
  })
}
