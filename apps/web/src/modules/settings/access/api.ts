import { endpoint } from '../../../utils/request/session'

export const requestAction = endpoint('action')
export const requestLogin = endpoint('login')
export const requestLogout = endpoint('logout')
export const requestOidc = endpoint('oidc')
export const requestPassword = endpoint('password')
export const requestProfile = endpoint('profile')
export const requestRegister = endpoint('register')
export const requestRevoke = endpoint('revoke')

export const identityEndpoints = {
  login: '/api/oidc',
  logout: '/api/logout',
  spaces: '/api/v1/spaces/list',
} as const
