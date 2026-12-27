import type { PlatformRoute } from '../../../router/routes'
import { ClipboardCheck } from '@lucide/vue'

export const platform = [
  {
    key: 'quality',
    detail: (parts, can) => parts.length === 1 && can('jobs.read'),
    group: '运营分析',
    label: '回答质量',
    icon: ClipboardCheck,
    order: 20,
    any: ['quality.list'],
    requiresSpace: true,
    load: () => import('./pages/platform/index.vue'),
  },
] satisfies PlatformRoute[]
