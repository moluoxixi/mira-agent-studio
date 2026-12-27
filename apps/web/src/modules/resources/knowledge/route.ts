import type { PlatformRoute } from '../../../router/routes'
import { BookOpenText } from '@lucide/vue'

export const platform = [
  {
    key: 'knowledge',
    group: '资源',
    label: '企业知识库',
    icon: BookOpenText,
    order: 40,
    any: ['knowledge.status'],
    requiresSpace: true,
    load: () => import('./pages/platform/index.vue'),
  },
] satisfies PlatformRoute[]
