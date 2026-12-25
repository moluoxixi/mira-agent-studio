import type { Route } from '../../../router/routes'
import { BookOpenText } from '@lucide/vue'
import { canRead } from '../../../permissions/pages.ts'
import { showInWorkspace } from './permission.ts'

export default [
  {
    key: 'knowledge',
    load: () => import('./index.vue'),
    menu: {
      section: ({ edit }) => (edit ? '资源' : '工作空间'),
      order: 7,
      label: '知识库',
      icon: BookOpenText,
      visible: showInWorkspace,
    },
  },
  {
    key: 'knowledge',
    load: () => import('./index.vue'),
    authorized: true,
    allow: canRead,
    menu: { section: '工作空间', order: 6, label: '知识库', icon: BookOpenText },
  },
] satisfies Route[]
