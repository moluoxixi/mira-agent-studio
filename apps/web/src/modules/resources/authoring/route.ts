import type { PlatformRoute } from '../../../router/routes'
import { Files } from '@lucide/vue'

export const platform = [
  {
    key: 'authoring',
    detail: (parts, can) => parts.length === 2 && /^[1-9]\d*$/.test(parts[1]) && can('sites.list'),
    group: '资源',
    label: '材料与个人网页',
    icon: Files,
    order: 68,
    any: ['intakes.list', 'sites.list'],
    requiresSpace: true,
    load: () => import('./pages/platform/index.vue'),
  },
] satisfies PlatformRoute[]
