import { Plug } from '@lucide/vue'
import type { Route, PlatformRoute } from '../../../router/routes'
import { canConnect } from './permission.ts'

export default [
  {
    key: 'connections',
    load: () => import('./index.vue'),
    allow: canConnect,
    activeMenu: 'models',
    title: '连接管理',
  },
] satisfies Route[]

export const platform = [
  {
    key: 'connections',
    group: '资源配置',
    label: '系统连接',
    icon: Plug,
    order: 20,
    any: ['connections.list'],
    requiresSpace: false,
    load: () => import('./pages/platform/index.vue'),
  },
] satisfies PlatformRoute[]
