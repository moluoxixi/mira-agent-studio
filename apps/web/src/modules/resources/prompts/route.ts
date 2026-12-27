import type { PlatformRoute } from '../../../router/routes'
import { NotebookPen } from '@lucide/vue'

export const platform = [
  {
    key: 'souls',
    detail: (parts) => parts.length === 1,
    group: '资源',
    label: 'Soul 角色库',
    icon: NotebookPen,
    order: 20,
    any: ['souls.list'],
    requiresSpace: true,
    load: () => import('./pages/platform/index.vue'),
  },
] satisfies PlatformRoute[]
