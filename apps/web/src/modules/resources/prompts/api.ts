export const operations = { save: 'prompt.save', remove: 'prompt.delete' } as const

export const soulApi = {
  draft: '/api/v1/souls/draft',
  read: '/api/v1/souls/read',
  export: '/api/v1/souls/export',
  save: '/api/v1/souls/save',
  import: '/api/v1/souls/import',
} as const
