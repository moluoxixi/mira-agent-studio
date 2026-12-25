import type { Route } from '../../../router/routes'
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
