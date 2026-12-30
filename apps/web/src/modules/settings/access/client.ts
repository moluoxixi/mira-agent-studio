import { can, endSession, post, principal } from '../../../utils/request/platform.ts'
import { identityEndpoints } from './api.ts'
import { exitReceipt, issuerAddress } from './logout.ts'

export async function loginScope() {
  const { requiresTenant } = await post(identityEndpoints.login, { discover: true })
  if (typeof requiresTenant !== 'boolean') throw Error('无法核对企业登录范围，请重新检查。')
  return requiresTenant
}

export function enterpriseChoices() {
  const user = principal.value
  if (!user) return []
  const prefix = 'tenant.switch.'
  return user.permissions
    .filter((name) => name.startsWith(prefix))
    .map((name) => name.slice(prefix.length))
    .filter((id) => /^[a-zA-Z0-9_-]{1,96}$/.test(id) && id !== user.tenant)
}

export async function beginEnterpriseLogin(tenant: string, path: string, switching = false) {
  const returnTo = ['home', 'chat', 'tasks', 'knowledge', 'business'].includes(path) ? path : 'home'
  if (switching && !enterpriseChoices().includes(tenant)) throw Error('企业切换范围已变化，请刷新后再试。')
  const selected = tenant.trim() || undefined
  const response = switching
    ? await endSession(identityEndpoints.login, { tenant, returnTo: 'home', switch: true })
    : await post(identityEndpoints.login, { tenant: selected, requiresTenant: !!selected, returnTo })
  const url = issuerAddress(response.url)
  if (!url) throw Error('登录地址不可用')
  return url.href
}

export async function leaveEnterprise(enterprise: boolean) {
  const result = await endSession(identityEndpoints.logout, { enterprise })
  return exitReceipt(result, enterprise)
}

type SpaceOption = { spaceId: string; name: string; state: string; isMember: number }
export async function spaceOptions() {
  const result: SpaceOption[] = []
  if (!can('spaces.list')) return result
  let after = ''
  do {
    const page = await post<{ items: SpaceOption[]; next?: string }>(identityEndpoints.spaces, {
      after: after || undefined,
    })
    if (
      !Array.isArray(page.items) ||
      page.items.some((item) => !item?.spaceId || typeof item.name !== 'string')
    )
      throw Error('业务空间列表不完整')
    result.push(...page.items.filter((item) => item.isMember === 1 && item.state === 'active'))
    if (page.next && page.next <= after) throw Error('业务空间列表顺序有误')
    after = page.next ?? ''
  } while (after)
  return result
}
