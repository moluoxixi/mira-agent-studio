import type { PlatformRoute, Route } from '../../../router/routes'
import { Boxes } from '@lucide/vue'
import { canEdit } from '../../../permissions/pages.ts'

export default [
  {
    key: 'skills',
    load: () => import('./index.vue'),
    allow: canEdit,
    menu: { section: '资源', order: 2, label: 'Skills 中心', icon: Boxes },
  },
] satisfies Route[]

export const platform = [
  {
    key: 'skills',
    group: '资源',
    label: 'Skills 中心',
    icon: Boxes,
    order: 30,
    any: ['skills.list'],
    requiresSpace: true,
    load: () => import('./pages/platform/index.vue'),
  },
] satisfies PlatformRoute[]
