import type { PlatformRoute } from '../../../router/routes'
import { ChartNoAxesColumn } from '@lucide/vue'

export const platform = [
  {
    key: 'runs',
    group: '运营分析',
    label: '运行记录',
    icon: ChartNoAxesColumn,
    order: 10,
    any: ['jobs.list', 'governance.search'],
    requiresSpace: true,
    load: () => import('./pages/platform/index.vue'),
  },
  {
    key: 'job-trace',
    detail: (parts, can) => parts.length === 1 && can('jobs.read'),
    group: '运营分析',
    label: '任务追溯',
    icon: ChartNoAxesColumn,
    order: 11,
    any: ['governance.trace'],
    hidden: true,
    load: () => import('./pages/platform/index.vue'),
  },
] satisfies PlatformRoute[]
