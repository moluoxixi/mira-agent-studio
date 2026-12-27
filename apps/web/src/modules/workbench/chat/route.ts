import type { PlatformRoute, Route } from '../../../router/routes'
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

export const platform = [
  {
    key: 'chat',
    group: '工作台',
    label: '对话工作台',
    order: 20,
    icon: MessagesSquare,
    any: ['jobs.submit', 'jobs.read'],
    load: () => import('./pages/db03/index.vue'),
  },
] satisfies PlatformRoute[]
