import type { PlatformRoute } from '../../../router/routes'
import { Server } from '@lucide/vue'

export const platform = [
  {
    key: 'environments',
    detail: (parts, can) =>
      can('runtime.catalog') &&
      parts.length === 2 &&
      /^E[1-4]$/.test(parts[0]) &&
      /^[1-9]\d*$/.test(parts[1]) &&
      Number.isSafeInteger(Number(parts[1])),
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
