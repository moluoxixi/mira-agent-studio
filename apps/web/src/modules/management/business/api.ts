import { endpoint } from '../../../utils/request/session.ts'

export const requestBusiness = endpoint('business')
export const requestEgress = endpoint('egress')
export const receiptPaths = {
  todo: '/api/v1/enterprise/todo',
  list: '/api/v1/jobs/list',
  read: '/api/v1/jobs/read',
  resume: '/api/v1/jobs/resume',
  retry: '/api/v1/jobs/retry',
  case: '/api/v1/staff/cases/read',
  staffRetry: '/api/v1/staff/cases/retry',
  staffFinish: '/api/v1/staff/cases/receipt',
  prepare: '/api/v1/enterprise/prepare',
  confirm: '/api/v1/enterprise/confirm',
  dispatch: '/api/v1/enterprise/dispatch',
  continue: '/api/v1/enterprise/continue',
  receipt: '/api/v1/enterprise/receipt',
}
