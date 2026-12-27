import type { PlatformRoute, Route } from '../../../router/routes'
import { ListChecks } from '@lucide/vue'

export default [
  {
    key: 'tasks',
    load: () => import('./index.vue'),
    menu: { section: '工作空间', order: 5, label: '任务中心', icon: ListChecks },
  },
] satisfies Route[]

export const platform = [
  {
    key: 'tasks',
    group: '工作台',
    label: '任务中心',
    order: 30,
    icon: ListChecks,
    any: ['jobs.list', 'jobs.read', 'jobs.receive'],
    load: () => import('./pages/db03/index.vue'),
  },
] satisfies PlatformRoute[]
