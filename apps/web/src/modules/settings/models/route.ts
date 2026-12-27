import type { PlatformRoute } from '../../../router/routes'
import { Cpu } from '@lucide/vue'

export const platform = [
  {
    key: 'models',
    group: '资源配置',
    label: '模型',
    icon: Cpu,
    order: 10,
    any: ['models.list'],
    requiresSpace: false,
    load: () => import('./pages/platform/index.vue'),
  },
] satisfies PlatformRoute[]
