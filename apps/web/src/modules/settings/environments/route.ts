import type { PlatformRoute } from '../../../router/routes'
import { Server } from '@lucide/vue'

export const platform = [
  {
    key: 'environments',
    group: '资源配置',
    label: '运行环境',
    icon: Server,
    order: 40,
    any: [
      'runtime.configure',
      'runtime.check',
      'runtime.publish',
      'runtime.withdraw',
      'runtime.bind',
      'runtime.inspect',
    ],
    requiresSpace: true,
    load: () => import('./pages/platform/index.vue'),
  },
] satisfies PlatformRoute[]
