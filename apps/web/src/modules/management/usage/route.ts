import type { Route } from '../../../router/routes'
import { Gauge } from '@lucide/vue'

export default [
  {
    key: 'usage',
    load: () => import('./index.vue'),
    menu: { section: '管理', order: 7, label: '用量与预算', icon: Gauge },
  },
] satisfies Route[]
