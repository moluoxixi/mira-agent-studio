import type { Route, PlatformRoute } from '../../../router/routes'
import { House, ListChecks, ShieldCheck } from '@lucide/vue'

export default [
  {
    key: 'business',
    load: () => import('./index.vue'),
    menu: {
      section: '管理',
      order: 3,
      label: ({ admin }) => (admin ? '业务权限与回执' : '业务回执'),
      icon: ShieldCheck,
    },
  },
  {
    key: 'home',
    load: () => import('./pages/authorized/index.vue'),
    authorized: true,
    menu: { section: '工作空间', order: 1, label: '工作首页', icon: House },
  },
  {
    key: 'tasks',
    load: () => import('./pages/authorized/index.vue'),
    authorized: true,
    menu: { section: '工作空间', order: 3, label: '任务中心', icon: ListChecks },
  },
  {
    key: 'business',
    load: () => import('./pages/authorized/index.vue'),
    authorized: true,
    menu: { section: '工作空间', order: 5, label: '业务回执', icon: ShieldCheck },
  },
] satisfies Route[]

export const platform = [
  {
    key: 'business',
    group: '工作台',
    label: '业务回执',
    icon: ShieldCheck,
    order: 40,
    any: ['enterprise.receipt'],
    requiresSpace: true,
    load: () => import('./pages/platform/index.vue'),
  },
] satisfies PlatformRoute[]
