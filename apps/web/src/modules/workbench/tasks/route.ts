import type { Route } from '../../../router/routes'
import { ListChecks } from '@lucide/vue'

export default [
  {
    key: 'tasks',
    load: () => import('./index.vue'),
    menu: { section: '工作空间', order: 5, label: '任务中心', icon: ListChecks },
  },
] satisfies Route[]
