import type { PlatformRoute, Route } from '../../../router/routes'
import { Bot } from '@lucide/vue'
import { canEdit, canUse } from './permission.ts'

export default [
  {
    key: 'agents',
    load: () => import('./index.vue'),
    menu: { section: '工作空间', order: 2, label: 'Agent 中心', icon: Bot },
  },
  {
    key: 'edit',
    load: () => import('./pages/editor/index.vue'),
    allow: canEdit,
    fullscreen: true,
    title: '编辑 Agent',
  },
  { key: 'use', load: () => import('./pages/use/index.vue'), allow: canUse, activeMenu: 'chat' },
] satisfies Route[]

export const platform = [
  {
    key: 'agents',
    group: '工作台',
    label: 'Agent 中心',
    order: 10,
    icon: Bot,
    any: [
      'agents.available',
      'agents.list',
      'agents.save',
      'grants.list',
      'grants.sponsors',
      'bindings.list',
      'deployments.list',
    ],
    load: () => import('./pages/db03/index.vue'),
  },
] satisfies PlatformRoute[]
