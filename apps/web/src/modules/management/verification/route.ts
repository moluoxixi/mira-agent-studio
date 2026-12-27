import type { PlatformRoute, Route } from '../../../router/routes'
import { TableProperties } from '@lucide/vue'

export default [] satisfies Route[]

export const platform = [
  {
    key: 'verification',
    group: '运营分析',
    label: '明细核验',
    icon: TableProperties,
    order: 30,
    any: ['verification.batches'],
    requiresSpace: true,
    load: () => import('./pages/platform/index.vue'),
  },
] satisfies PlatformRoute[]
