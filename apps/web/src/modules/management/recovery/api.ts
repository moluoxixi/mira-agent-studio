import { endpoint } from '../../../utils/request/session.ts'

export const requestRecovery = endpoint('recovery')

export const platformApi = {
  status: '/api/v1/recovery/status',
  policy: '/api/v1/recovery/policy',
  hold: '/api/v1/recovery/hold',
  release: '/api/v1/recovery/release',
  preview: '/api/v1/recovery/preview',
  cleanup: '/api/v1/recovery/cleanup',
} as const
