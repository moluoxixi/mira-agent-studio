import { data } from '../../../composables/useSession'
import { attempt } from '../../../composables/useUi'
import { init } from '../../../composables/useWorkspace'
import { go } from '../../../router/navigation'
import { requestLogout } from './api'

export async function signOut() {
  await attempt(async () => {
    await requestLogout()
    localStorage.removeItem('miraTeam')
    data.value = undefined
    go('home', true)
    await init()
  })
}
export { beginEnterpriseLogin, enterpriseChoices, leaveEnterprise, spaceOptions } from './client.ts'
