import type { PlatformRoute } from '../../../router/routes'
import { House } from '@lucide/vue'

export const platform = [
  {
    key: 'home',
    group: '工作台',
    label: '工作首页',
    order: 1,
    icon: House,
    any: [],
    load: () => import('./pages/db03/index.vue'),
  },
] satisfies PlatformRoute[]
