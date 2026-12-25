import type { Route } from '../../../router/routes'
import { Cpu } from '@lucide/vue'
import { canEdit } from '../../../permissions/pages.ts'

export default [
  {
    key: 'models',
    load: () => import('./index.vue'),
    allow: canEdit,
    menu: { section: '管理', order: 9, label: '模型与连接', icon: Cpu },
  },
] satisfies Route[]
