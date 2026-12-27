import type { PlatformRoute, Route } from '../../../router/routes'
import { Bell } from '@lucide/vue'

export default [] satisfies Route[]

export const platform = [
  {
    key: 'notices',
    group: '个人',
    label: '待办与通知',
    icon: Bell,
    order: 10,
    any: [
      'notices.list',
      'notices.settings',
      'notices.tasks',
      'budget.decide',
      'staff.read',
      'enterprise.receipt',
    ],
    load: () => import('./pages/platform/index.vue'),
  },
] satisfies PlatformRoute[]
