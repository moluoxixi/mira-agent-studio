import type { PlatformRoute, Route } from '../../../router/routes'
import { House } from '@lucide/vue'

export default [
  {
    key: 'home',
    load: () => import('./index.vue'),
    menu: { section: '工作空间', order: 1, label: '工作首页', icon: House },
  },
] satisfies Route[]

export const platform = [
  {
    key: 'home',
    group: '工作台',
    label: '工作首页',
    order: 1,
    icon: House,
    any: [],
    load: () => import('./pages/db03/index.vue'),
  },
] satisfies PlatformRoute[]
