import type { PlatformRoute, Route } from '../../../router/routes'
import { Compass } from '@lucide/vue'

export default [
  {
    key: 'catalog',
    load: () => import('./index.vue'),
    menu: { section: '工作空间', order: 6, label: '资源广场', icon: Compass },
  },
] satisfies Route[]

export const platform = [
  {
    key: 'catalog',
    group: '资源',
    label: '资源广场',
    icon: Compass,
    order: 60,
    any: ['catalog.list'],
    requiresSpace: true,
    load: () => import('./pages/platform/index.vue'),
  },
] satisfies PlatformRoute[]
