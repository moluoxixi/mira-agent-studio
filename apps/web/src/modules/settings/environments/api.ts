import { endpoint } from '../../../utils/request/session'

export const requestEnvironments = endpoint('environments')

export const runtimePaths = {
  catalog: '/api/v1/environments/catalog',
  configure: '/api/v1/environments/configure',
  check: '/api/v1/environments/check',
  publish: '/api/v1/environments/publish',
  withdraw: '/api/v1/environments/withdraw',
  bind: '/api/v1/environments/bind',
  inspect: '/api/v1/environments/inspect',
} as const
