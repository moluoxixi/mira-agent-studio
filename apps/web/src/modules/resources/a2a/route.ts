import type { PlatformRoute } from '../../../router/routes'
import { Network } from '@lucide/vue'

export const platform = [
  {
    key: 'a2a',
    group: '资源',
    label: '外部助手协作',
    icon: Network,
    order: 69,
    any: ['a2a.cards'],
    requiresSpace: true,
    load: () => import('./pages/platform/index.vue'),
  },
] satisfies PlatformRoute[]
