import type { PlatformRoute } from '../../../router/routes'
import { TableProperties } from '@lucide/vue'

export const platform = [
  {
    key: 'verification',
    detail: (parts, can) => parts.length === 1 && can('jobs.read'),
    group: '运营分析',
    label: '明细核验',
    icon: TableProperties,
    order: 30,
    any: ['verification.batches'],
    requiresSpace: true,
    load: () => import('./pages/platform/index.vue'),
  },
] satisfies PlatformRoute[]
