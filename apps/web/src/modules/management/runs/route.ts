import type { Route } from '../../../router/routes'
import { ChartNoAxesColumn } from '@lucide/vue'
import { canEdit } from '../../../permissions/pages.ts'

export default [
  {
    key: 'runs',
    load: () => import('./index.vue'),
    menu: { section: '管理', order: 5, label: '运行记录', icon: ChartNoAxesColumn },
  },
  {
    key: 'changes',
    load: () => import('./index.vue'),
    allow: canEdit,
    activeMenu: 'runs',
    title: '变更日志',
  },
] satisfies Route[]
