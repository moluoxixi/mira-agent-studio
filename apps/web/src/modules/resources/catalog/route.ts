import type { Route } from '../../../router/routes'
import { Compass } from '@lucide/vue'

export default [
  {
    key: 'catalog',
    load: () => import('./index.vue'),
    menu: { section: '工作空间', order: 6, label: '资源广场', icon: Compass },
  },
] satisfies Route[]
