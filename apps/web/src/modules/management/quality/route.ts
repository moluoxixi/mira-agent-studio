import type { PlatformRoute, Route } from '../../../router/routes'
import { ClipboardCheck } from '@lucide/vue'

export default [
  {
    key: 'quality',
    load: () => import('./index.vue'),
    menu: { section: '管理', order: 2, label: '回答质量', icon: ClipboardCheck },
  },
] satisfies Route[]

export const platform = [
  {
    key: 'quality',
    group: '运营分析',
    label: '回答质量',
    icon: ClipboardCheck,
    order: 20,
    any: ['quality.list'],
    requiresSpace: true,
    load: () => import('./pages/platform/index.vue'),
  },
] satisfies PlatformRoute[]
