import type { Route } from '../../../router/routes'
import { ClipboardCheck } from '@lucide/vue'
import { canApprove } from './permission.ts'

export default [
  {
    key: 'reviews',
    load: () => import('./index.vue'),
    authorized: true,
    allow: canApprove,
    menu: { section: '工作空间', order: 4, label: '执行审批', icon: ClipboardCheck },
  },
] satisfies Route[]
