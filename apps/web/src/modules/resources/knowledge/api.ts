import { endpoint } from '../../../utils/request/session.ts'

export const requestKnowledge = endpoint('knowledge')
export const requestPolicyDoc = endpoint('policyDoc')

export const libraryPaths = {
  status: 'knowledge/status',
  catalog: 'knowledge/catalog',
  probe: 'knowledge/probe',
  bind: 'knowledge/bind',
  repair: 'knowledge/repair',
  disable: 'knowledge/disable',
  documents: 'knowledge/documents',
  chunks: 'knowledge/chunks',
  citation: 'knowledge/citation',
  search: 'knowledge/search',
} as const

export const sourcePaths = { issue: 'knowledge/issue', withdraw: 'knowledge/withdraw' } as const
