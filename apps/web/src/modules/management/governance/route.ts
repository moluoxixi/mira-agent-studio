import type { PlatformRoute } from '../../../router/routes'
import { ScanSearch } from '@lucide/vue'

export const platform = [
  {
    key: 'governance',
    detail: (parts, can) => parts.length === 1 && can('governance.inspect'),
    group: '平台治理',
    label: '治理事项',
    icon: ScanSearch,
    order: 10,
    any: ['governance.list', 'governance.inspect'],
    load: () => import('./pages/platform/index.vue'),
  },
] satisfies PlatformRoute[]
