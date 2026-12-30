import type { PlatformRoute } from '../../../router/routes'
import { Boxes } from '@lucide/vue'

export const platform = [
  {
    key: 'skills',
    detail: (parts) => parts.length === 1,
    group: '资源',
    label: 'Skills 中心',
    keywords: '技能',
    icon: Boxes,
    order: 30,
    any: ['skills.list'],
    requiresSpace: true,
    load: () => import('./pages/platform/index.vue'),
  },
] satisfies PlatformRoute[]
