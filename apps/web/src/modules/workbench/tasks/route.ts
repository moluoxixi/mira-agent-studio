import type { PlatformRoute } from '../../../router/routes'
import { ListChecks } from '@lucide/vue'

export const platform = [
  {
    key: 'tasks',
    detail: (parts, can) => parts.length === 1 && can('jobs.read'),
    group: '工作台',
    label: '任务中心',
    order: 30,
    icon: ListChecks,
    any: ['jobs.list', 'jobs.read', 'jobs.receive'],
    load: () => import('./pages/db03/index.vue'),
  },
] satisfies PlatformRoute[]
