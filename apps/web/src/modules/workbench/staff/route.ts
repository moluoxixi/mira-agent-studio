import type { Route, PlatformRoute } from '../../../router/routes'
import { ContactRound } from '@lucide/vue'

export default [
  {
    key: 'staff',
    load: () => import('./index.vue'),
    menu: { section: '工作空间', order: 3, label: '数字员工', icon: ContactRound },
  },
] satisfies Route[]

export const platform = [
  {
    key: 'staff',
    group: '工作台',
    label: '数字员工',
    icon: ContactRound,
    order: 35,
    any: ['staff.read'],
    requiresSpace: true,
    load: () => import('./pages/platform/index.vue'),
  },
] satisfies PlatformRoute[]
