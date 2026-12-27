import type { PlatformRoute } from '../../../router/routes'
import { Server } from '@lucide/vue'

export const platform = [
  {
    key: 'environment-library',
    group: '资源',
    label: '环境目录',
    icon: Server,
    order: 50,
    any: ['runtime.catalog'],
    requiresSpace: true,
    load: () => import('./pages/platform/index.vue'),
  },
] satisfies PlatformRoute[]
