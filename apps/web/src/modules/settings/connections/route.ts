import type { PlatformRoute } from '../../../router/routes'
import { Plug } from '@lucide/vue'

export const platform = [
  {
    key: 'connections',
    detail: (parts, can, space) => !!space && can('a2a.cards') && parts.length === 1 && parts[0] === 'a2a',
    group: '资源配置',
    label: '系统连接',
    icon: Plug,
    order: 20,
    any: ['connections.list'],
    requiresSpace: false,
    load: () => import('./pages/platform/index.vue'),
  },
] satisfies PlatformRoute[]
