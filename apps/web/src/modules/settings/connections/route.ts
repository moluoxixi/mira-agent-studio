import type { PlatformRoute } from '../../../router/routes'
import { Plug } from '@lucide/vue'

export const platform = [
  {
    key: 'connections',
    group: '资源配置',
    label: '系统连接',
    icon: Plug,
    order: 20,
    any: ['connections.list'],
    requiresSpace: false,
    load: () => import('./pages/platform/index.vue'),
  },
] satisfies PlatformRoute[]
