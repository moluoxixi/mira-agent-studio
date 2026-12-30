import type { PlatformRoute } from '../../../router/routes'
import { Compass } from '@lucide/vue'

export const platform = [
  {
    key: 'catalog',
    detail: ([kind, id, version], can) => {
      if (kind === 'health') return !id && can('capabilities.repair')
      return kind === 'in'
        ? !!id && /^[1-9]\d*$/.test(version) && can('catalog.list')
        : (kind === 'skill' || kind === 'soul') &&
            /^[1-9]\d*$/.test(version) &&
            can('catalog.list') &&
            can('catalog.submit') &&
            can(kind + 's.list') &&
            can(kind + 's.grant')
    },
    group: '资源',
    label: '资源广场',
    icon: Compass,
    order: 60,
    any: [
      'catalog.list',
      'capabilities.search',
      'capabilities.terms',
      'capabilities.aliases',
      'capabilities.reviewDescription',
      'capabilities.repair',
    ],
    requiresSpace: true,
    load: () => import('./pages/platform/index.vue'),
  },
] satisfies PlatformRoute[]
