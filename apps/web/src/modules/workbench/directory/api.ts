import { endpoint } from '../../../utils/request/session'

export const requestCards = endpoint('cards')
export const sendPath = (team: string, agent: string) => 'a2a/' + team + '/' + agent
