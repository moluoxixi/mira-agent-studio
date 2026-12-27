import type { PlatformRoute, Route } from '../../../router/routes'
import { ArchiveRestore } from '@lucide/vue'

export default [] satisfies Route[]

export const platform = [
  {
    key: 'recovery',
    group: '平台治理',
    label: '保留与恢复',
    icon: ArchiveRestore,
    order: 30,
    any: ['recovery.status'],
    load: () => import('./pages/platform/index.vue'),
  },
] satisfies PlatformRoute[]
