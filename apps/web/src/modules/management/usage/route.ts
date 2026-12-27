import type { PlatformRoute, Route } from '../../../router/routes'
import { Gauge, Wallet } from '@lucide/vue'

export default [
  {
    key: 'usage',
    load: () => import('./index.vue'),
    menu: { section: '管理', order: 7, label: '用量与预算', icon: Gauge },
  },
] satisfies Route[]

export const platform = [
  {
    key: 'my-usage',
    group: '个人',
    label: '我的用量',
    icon: Gauge,
    order: 20,
    any: ['budget.mine'],
    load: () => import('./pages/mine/index.vue'),
  },
  {
    key: 'usage',
    group: '运营分析',
    label: '用量与费用',
    icon: Gauge,
    order: 40,
    any: ['budget.balance', 'budget.ledger', 'budget.alerts'],
    load: () => import('./pages/platform/index.vue'),
  },
  {
    key: 'quota',
    group: '资源配置',
    label: '资源配额',
    icon: Wallet,
    order: 40,
    any: ['budget.quota', 'budget.requests', 'budget.baseline', 'budget.exception'],
    load: () => import('./pages/quota/index.vue'),
  },
] satisfies PlatformRoute[]
