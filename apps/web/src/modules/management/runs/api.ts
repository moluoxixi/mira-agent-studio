import { endpoint } from '../../../utils/request/session.ts'

export const requestRecords = endpoint('records')

export const platformApi = {
  list: '/api/v1/jobs/list',
  read: '/api/v1/jobs/read',
  events: '/api/v1/jobs/events',
  search: '/api/v1/governance/search',
  trace: '/api/v1/governance/trace',
  traceExport: '/api/v1/governance/traceExport',
} as const
