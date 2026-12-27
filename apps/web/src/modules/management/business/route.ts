import type { PlatformRoute } from '../../../router/routes'
import { ShieldCheck } from '@lucide/vue'

export const platform = [
  {
    key: 'business',
    detail: (parts) => (parts[0] === 'staff' ? parts.length === 2 : parts.length === 1),
    group: '工作台',
    label: '业务回执',
    icon: ShieldCheck,
    order: 40,
    any: ['enterprise.receipt'],
    requiresSpace: true,
    load: () => import('./pages/platform/index.vue'),
  },
] satisfies PlatformRoute[]
