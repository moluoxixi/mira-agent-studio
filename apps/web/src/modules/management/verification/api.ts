import { endpoint } from '../../../utils/request/session.ts'

export const requestVerification = endpoint('verification')

export const platformApi = {
  start: '/api/v1/verification/start',
  progress: '/api/v1/verification/progress',
  resume: '/api/v1/verification/resume',
  correct: '/api/v1/verification/correct',
  batches: '/api/v1/verification/batches',
} as const
