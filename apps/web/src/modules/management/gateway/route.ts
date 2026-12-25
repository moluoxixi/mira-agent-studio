import type { Route } from '../../../router/routes'
import { Cable, Layers3 } from '@lucide/vue'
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
