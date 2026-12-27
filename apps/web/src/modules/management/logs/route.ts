import type { PlatformRoute, Route } from '../../../router/routes'
import { ListChecks, Logs } from '@lucide/vue'

export default [
  {
    key: 'logs',
    load: () => import('./index.vue'),
    menu: { section: '管理', order: 6, label: '日志中心', icon: ListChecks },
  },
] satisfies Route[]

export const platform = [
  {
    key: 'audit',
    group: '平台治理',
    label: '操作审计',
    icon: ListChecks,
    order: 20,
    any: ['audit.list'],
    load: () => import('./pages/platform/index.vue'),
  },
  {
    key: 'logs',
    group: '平台治理',
    label: '系统日志',
    icon: Logs,
    order: 30,
    any: ['log.read'],
    load: () => import('./pages/system/index.vue'),
  },
] satisfies PlatformRoute[]
