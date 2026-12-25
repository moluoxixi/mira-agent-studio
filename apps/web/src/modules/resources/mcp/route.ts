import type { Route } from '../../../router/routes'
import { Cable } from '@lucide/vue'
import { canEdit } from '../../../permissions/pages.ts'

export default [
  {
    key: 'mcp',
    load: () => import('./index.vue'),
    allow: canEdit,
    menu: { section: '资源', order: 3, label: 'MCP 服务', icon: Cable },
  },
] satisfies Route[]
