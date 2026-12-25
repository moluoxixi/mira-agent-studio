import type { Route } from '../../../router/routes'
import { MessagesSquare } from '@lucide/vue'
import { canRead } from '../../../permissions/pages.ts'

export default [
  {
    key: 'chat',
    load: () => import('./index.vue'),
    menu: { section: '工作空间', order: 4, label: '对话工作台', icon: MessagesSquare },
  },
  {
    key: 'chat',
    load: () => import('./pages/platform/index.vue'),
    authorized: true,
    allow: canRead,
    menu: { section: '工作空间', order: 2, label: '对话工作台', icon: MessagesSquare },
  },
] satisfies Route[]
