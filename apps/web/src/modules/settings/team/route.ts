import type { Route } from '../../../router/routes'
import { UsersRound } from '@lucide/vue'

export default [
  {
    key: 'team',
    load: () => import('./index.vue'),
    menu: { section: '管理', order: 10, label: '团队与权限', icon: UsersRound },
  },
] satisfies Route[]
