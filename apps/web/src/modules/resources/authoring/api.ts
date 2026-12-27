import { endpoint } from '../../../utils/request/session'

export const requestAuthoring = endpoint('authoring')

export const intakeApi = {
  list: '/api/v1/intakes/list',
  create: '/api/v1/intakes/create',
  upload: '/api/v1/intakes/upload',
  check: '/api/v1/intakes/check',
  confirm: '/api/v1/intakes/confirm',
} as const
export const siteApi = {
  list: '/api/v1/sites/list',
  preview: '/api/v1/sites/preview',
  read: '/api/v1/sites/read',
  save: '/api/v1/sites/saveDraft',
  publish: '/api/v1/sites/publish',
  review: '/api/v1/sites/review',
  withdraw: '/api/v1/sites/withdraw',
  query: '/api/v1/sites/query',
  edit: '/api/v1/siteedit/aiEdit',
  commit: '/api/v1/siteedit/saveDraft',
  restore: '/api/v1/siteedit/restoreAsDraft',
  models: '/api/v1/models/list',
} as const
