import type { Route } from '../../../router/routes'
import { Bot, Server } from '@lucide/vue'
import { canConfigure } from './permission.ts'

export default [
  {
    key: 'agents',
    load: () => import('./index.vue'),
    authorized: true,
    allow: canConfigure,
    menu: { section: '管理', order: 1, label: 'Agent 中心', icon: Bot },
  },
  {
    key: 'environments',
    load: () => import('./index.vue'),
    authorized: true,
    allow: canConfigure,
    menu: { section: '管理', order: 2, label: '运行环境', icon: Server },
  },
] satisfies Route[]
