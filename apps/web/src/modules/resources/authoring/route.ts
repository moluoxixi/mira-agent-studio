import type { PlatformRoute, Route } from '../../../router/routes'
import { Files } from '@lucide/vue'

export default [] satisfies Route[]

export const platform = [
  {
    key: 'authoring',
    group: '资源',
    label: '材料与个人网页',
    icon: Files,
    order: 68,
    any: ['intakes.list', 'sites.list'],
    requiresSpace: true,
    load: () => import('./pages/platform/index.vue'),
  },
] satisfies PlatformRoute[]
