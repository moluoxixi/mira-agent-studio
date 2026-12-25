import type { Route } from '../../../router/routes'
import { canConnect } from './permission.ts'

export default [
  {
    key: 'connections',
    load: () => import('./index.vue'),
    allow: canConnect,
    activeMenu: 'models',
    title: '连接管理',
  },
] satisfies Route[]
