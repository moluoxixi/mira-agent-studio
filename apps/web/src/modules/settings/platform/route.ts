import type { Route } from '../../../router/routes'
import { isOperator } from '../../../permissions/pages.ts'

export default [
  { key: 'platform', load: () => import('./index.vue'), allow: isOperator, title: '平台管理' },
] satisfies Route[]
