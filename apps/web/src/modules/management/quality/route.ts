import type { Route } from '../../../router/routes'
import { ClipboardCheck } from '@lucide/vue'

export default [
  {
    key: 'quality',
    load: () => import('./index.vue'),
    menu: { section: '管理', order: 2, label: '回答质量', icon: ClipboardCheck },
  },
] satisfies Route[]
