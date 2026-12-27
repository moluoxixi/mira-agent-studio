import type { PlatformRoute, Route } from '../../../router/routes'
import { UsersRound, ShieldCheck } from '@lucide/vue'

export default [
  {
    key: 'team',
    load: () => import('./index.vue'),
    menu: { section: '管理', order: 10, label: '团队与权限', icon: UsersRound },
  },
] satisfies Route[]

export const platform = [
  {
    key: 'spaces',
    group: '空间与资源权限',
    label: '业务空间',
    icon: UsersRound,
    order: 10,
    any: ['spaces.list'],
    load: () => import('./pages/platform/index.vue'),
  },
  {
    key: 'integration',
    group: '企业接入',
    label: '企业接入',
    icon: ShieldCheck,
    order: 10,
    any: ['integration.status', 'spaces.mode', 'spaces.mode.review'],
    load: () => import('./pages/integration/index.vue'),
  },
] satisfies PlatformRoute[]
