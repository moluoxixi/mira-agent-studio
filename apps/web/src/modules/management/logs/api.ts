import { endpoint } from '../../../utils/request/session.ts'

export const requestLogs = endpoint('logs')

export const platformApi = {
  list: '/api/v1/audit/list',
  read: '/api/v1/log/read',
  export: '/api/v1/log/export',
  exportReceipt: '/api/v1/log/exportReceipt',
} as const
