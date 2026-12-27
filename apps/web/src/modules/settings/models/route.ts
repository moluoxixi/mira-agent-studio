import type { Route, PlatformRoute } from '../../../router/routes'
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

export const platform = [
  {
    key: 'models',
    group: '资源配置',
    label: '模型',
    icon: Cpu,
    order: 10,
    any: ['models.list'],
    requiresSpace: false,
    load: () => import('./pages/platform/index.vue'),
  },
] satisfies PlatformRoute[]
