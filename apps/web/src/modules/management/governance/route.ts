import type { PlatformRoute, Route } from '../../../router/routes'
import { ScanSearch } from '@lucide/vue'

export default [] satisfies Route[]

export const platform = [
  {
    key: 'governance',
    group: '平台治理',
    label: '治理事项',
    icon: ScanSearch,
    order: 10,
    any: ['governance.list', 'governance.inspect'],
    load: () => import('./pages/platform/index.vue'),
  },
] satisfies PlatformRoute[]
