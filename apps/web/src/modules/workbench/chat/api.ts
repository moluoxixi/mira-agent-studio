import { endpoint } from '../../../utils/request/session'

export const requestBusiness = endpoint('business')
export const requestExportPolicy = endpoint('exportPolicy')
export const requestJobs = endpoint('jobs')

export const conversationPaths = {
  agents: 'conversations/agents',
  list: 'conversations/list',
  answer: 'conversations/answer',
  submit: 'conversations/submit',
} as const
