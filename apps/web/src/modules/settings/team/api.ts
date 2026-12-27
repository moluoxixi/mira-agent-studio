export const directoryPaths = {
  preview: 'directory/preview',
  departure: 'directory/departure',
  status: 'directory/status',
  apply: 'directory/apply',
  stop: 'directory/stop',
} as const

export const platformApi = {
  list: '/api/v1/spaces/list',
  members: '/api/v1/spaces/members',
  candidates: '/api/v1/spaces/candidates',
  create: '/api/v1/spaces/create',
  rename: '/api/v1/spaces/rename',
  add: '/api/v1/spaces/add',
  remove: '/api/v1/spaces/remove',
  role: '/api/v1/spaces/role',
  transfer: '/api/v1/spaces/transfer',
  appoint: '/api/v1/spaces/appoint',
  preview: '/api/v1/spaces/mode/preview',
  commit: '/api/v1/spaces/mode/commit',
  cancel: '/api/v1/spaces/mode/cancel',
  integration: '/api/v1/integration/status',
} as const
