import type { PlatformRoute, Route } from '../../../router/routes'
import { NotebookPen } from '@lucide/vue'
import { canEdit } from '../../../permissions/pages.ts'

export default [
  {
    key: 'prompts',
    load: () => import('./index.vue'),
    allow: canEdit,
    menu: { section: '资源', order: 1, label: 'Soul 角色库', icon: NotebookPen },
  },
] satisfies Route[]

export const platform = [
  {
    key: 'souls',
    group: '资源',
    label: 'Soul 角色库',
    icon: NotebookPen,
    order: 20,
    any: ['souls.list'],
    requiresSpace: true,
    load: () => import('./pages/platform/index.vue'),
  },
] satisfies PlatformRoute[]
