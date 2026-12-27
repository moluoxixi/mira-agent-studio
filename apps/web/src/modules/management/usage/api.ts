import { endpoint } from '../../../utils/request/session.ts'

export const requestBilling = endpoint('billing')
export const requestBusiness = endpoint('business')

export const platformApi = {
  mine: '/api/v1/budget/mine',
  quotaInfo: '/api/v1/budget/quotaInfo',
  quota: '/api/v1/budget/quota',
  quotaReceipt: '/api/v1/budget/quotaReceipt',
  balance: '/api/v1/budget/balance',
  alerts: '/api/v1/budget/alerts',
  correct: '/api/v1/budget/correct',
  baseline: '/api/v1/budget/baseline',
  baselines: '/api/v1/budget/baselines',
  exception: '/api/v1/budget/exception',
  exceptionRule: '/api/v1/budget/exceptionRule',
  requests: '/api/v1/budget/requests',
  decide: '/api/v1/budget/decide',
  ledger: '/api/v1/budget/ledger',
} as const
