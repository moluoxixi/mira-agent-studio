import { endpoint } from '../../../utils/request/session.ts'

export const requestInbox = endpoint('inbox')
export const requestSync = endpoint('sync')

export const platformApi = {
  list: '/api/v1/notices/list',
  tasks: '/api/v1/notices/tasks',
  settings: '/api/v1/notices/settings',
  open: '/api/v1/notices/open',
  route: '/api/v1/notices/route',
  consent: '/api/v1/notices/consent',
  send: '/api/v1/notices/send',
  receipt: '/api/v1/notices/receipt',
} as const
