import { endpoint } from '../../../utils/request/session'

export const requestImport = endpoint('import')
export const requestSkillDistribution = endpoint('skillDistribution')
export const requestSkillDrafts = endpoint('skillDrafts')
export const requestSkillFiles = endpoint('skillFiles')

export const skillApi = {
  draft: '/api/v1/skills/draft',
  read: '/api/v1/skills/read',
  export: '/api/v1/skills/export',
  save: '/api/v1/skills/save',
} as const
