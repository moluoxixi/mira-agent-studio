import type { PlatformRoute } from '../../../router/routes'
import { ClipboardCheck } from '@lucide/vue'

export const platform = [
  {
    key: 'reviews',
    group: '平台治理',
    order: 5,
    label: '审核中心',
    icon: ClipboardCheck,
    any: ['agents.reviewList'],
    requiresSpace: true,
    load: () => import('./pages/db03/index.vue'),
  },
] satisfies PlatformRoute[]
