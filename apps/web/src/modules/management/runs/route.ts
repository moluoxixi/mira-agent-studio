import type { PlatformRoute, Route } from '../../../router/routes'
import { ChartNoAxesColumn } from '@lucide/vue'
import { canEdit } from '../../../permissions/pages.ts'

export default [
  {
    key: 'runs',
    load: () => import('./index.vue'),
    menu: { section: '管理', order: 5, label: '运行记录', icon: ChartNoAxesColumn },
  },
  {
    key: 'changes',
    load: () => import('./index.vue'),
    allow: canEdit,
    activeMenu: 'runs',
    title: '变更日志',
  },
] satisfies Route[]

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
    group: '运营分析',
    label: '任务追溯',
    icon: ChartNoAxesColumn,
    order: 11,
    any: ['governance.trace'],
    hidden: true,
    load: () => import('./pages/platform/index.vue'),
  },
] satisfies PlatformRoute[]
