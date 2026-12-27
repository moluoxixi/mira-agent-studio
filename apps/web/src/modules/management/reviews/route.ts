import type { PlatformRoute, Route } from '../../../router/routes'
import { ClipboardCheck } from '@lucide/vue'
import { canEdit } from '../../../permissions/pages.ts'

export default [
  {
    key: 'reviews',
    load: () => import('./index.vue'),
    allow: canEdit,
    menu: { section: '管理', order: 1, label: '审核中心', icon: ClipboardCheck },
  },
] satisfies Route[]

export const platform = [
  {
    key: 'reviews',
    group: '平台治理',
    order: 5,
    label: '审核中心',
    icon: ClipboardCheck,
    any: ['agents.reviewList'],
    requiresSpace: true,
    load: () => import('./pages/db03/index.vue'),
  },
] satisfies PlatformRoute[]
