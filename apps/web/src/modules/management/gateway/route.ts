import type { Route, PlatformRoute } from '../../../router/routes'
import { Cable, Layers3 } from '@lucide/vue'
import { gatewayPermissions } from './approval.ts'
import { canManageGateway, canTestGateway } from './permission.ts'

export default [
  {
    key: 'gateway',
    load: () => import('./index.vue'),
    allow: canTestGateway,
    menu: { section: '管理', order: 4, label: 'MCP 网关联测', icon: Layers3 },
  },
  {
    key: 'gateway',
    load: () => import('./pages/policy/index.vue'),
    authorized: true,
    allow: canManageGateway,
    menu: { section: '管理', order: 3, label: 'MCP 授权', icon: Cable },
  },
] satisfies Route[]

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
