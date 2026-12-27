import { endpoint } from '../../../utils/request/session.ts'

export const requestExportPolicy = endpoint('exportPolicy')
export const requestImpact = endpoint('impact')
export const requestIncident = endpoint('incident')
export const requestNotify = endpoint('notify')
export const requestRetention = endpoint('retention')

export const platformApi = {
  scan: '/api/v1/governance/scan',
  list: '/api/v1/governance/list',
  inspect: '/api/v1/governance/inspect',
  assign: '/api/v1/governance/assign',
  resolve: '/api/v1/governance/resolve',
  export: '/api/v1/governance/export',
} as const
