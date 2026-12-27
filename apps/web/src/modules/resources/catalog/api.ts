export const catalogApi = {
  search: '/api/v1/capabilities/search',
  describe: '/api/v1/capabilities/describe',
  terms: '/api/v1/capabilities/terms',
  reviewDescription: '/api/v1/capabilities/reviewDescription',
  repair: '/api/v1/capabilities/repair',
  offers: '/api/v1/catalog/list',
  submit: '/api/v1/catalog/submit',
  review: '/api/v1/catalog/review',
  accept: '/api/v1/catalog/accept',
  withdraw: '/api/v1/catalog/withdraw',
  resolve: '/api/v1/catalog/resolve',
  spaces: '/api/v1/spaces/list',
  portable: '/api/v1/skills/read',
} as const
export const assetApi = {
  soul: { list: '/api/v1/souls/list', publish: '/api/v1/souls/publish', diff: '/api/v1/souls/diff' },
  skill: { list: '/api/v1/skills/list', publish: '/api/v1/skills/publish', diff: '/api/v1/skills/diff' },
} as const
