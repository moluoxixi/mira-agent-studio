import type { Route } from '../../../router/routes'
import { House } from '@lucide/vue'

export default [
  {
    key: 'home',
    load: () => import('./index.vue'),
    menu: { section: '工作空间', order: 1, label: '工作首页', icon: House },
  },
] satisfies Route[]
