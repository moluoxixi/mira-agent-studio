import type { Route } from '../../../router/routes'
import { ListChecks } from '@lucide/vue'

export default [
  {
    key: 'logs',
    load: () => import('./index.vue'),
    menu: { section: '管理', order: 6, label: '日志中心', icon: ListChecks },
  },
] satisfies Route[]
