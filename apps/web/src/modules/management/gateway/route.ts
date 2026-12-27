import type { PlatformRoute } from '../../../router/routes'
import { Cable } from '@lucide/vue'
import { gatewayPermissions } from './approval.ts'

export const platform = [
  {
    key: 'gateway-policy',
    group: 'MCP 网关管理',
    label: '授权与工具',
    icon: Cable,
    order: 10,
    any: gatewayPermissions,
    requiresSpace: true,
    load: () => import('./pages/platform/index.vue'),
  },
] satisfies PlatformRoute[]
