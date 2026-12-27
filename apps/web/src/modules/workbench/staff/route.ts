import type { PlatformRoute } from '../../../router/routes'
import { ContactRound } from '@lucide/vue'

export const platform = [
  {
    key: 'staff',
    detail: (parts) => parts.length <= 2,
    group: '工作台',
    label: '数字员工',
    icon: ContactRound,
    order: 35,
    any: ['staff.read'],
    requiresSpace: true,
    load: () => import('./pages/platform/index.vue'),
  },
] satisfies PlatformRoute[]
