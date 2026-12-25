import { endpoint } from '../../../utils/request/session'

export const requestQuality = endpoint('quality')
export const requestState = endpoint('state')
export const operations = { offline: 'agent.offline', remove: 'agent.delete', save: 'agent.save' } as const
