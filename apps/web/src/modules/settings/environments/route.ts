import type { Route } from '../../../router/routes'
import { Server } from '@lucide/vue'
import { canEdit } from '../../../permissions/pages.ts'

export default [
  {
    key: 'environments',
    load: () => import('./index.vue'),
    allow: canEdit,
    menu: { section: '管理', order: 8, label: '运行环境', icon: Server },
  },
] satisfies Route[]
