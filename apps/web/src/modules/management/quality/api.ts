import { endpoint } from '../../../utils/request/session.ts'

export const requestQuality = endpoint('quality')

export const platformApi = {
  list: '/api/v1/quality/list',
  submit: '/api/v1/quality/submit',
  review: '/api/v1/quality/review',
  retest: '/api/v1/quality/retest',
  history: '/api/v1/quality/history',
  run: '/api/v1/quality/run',
} as const
