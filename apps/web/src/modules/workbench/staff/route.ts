import type { Route } from '../../../router/routes'
import { ContactRound } from '@lucide/vue'

export default [
  {
    key: 'staff',
    load: () => import('./index.vue'),
    menu: { section: '工作空间', order: 3, label: '数字员工', icon: ContactRound },
  },
] satisfies Route[]
