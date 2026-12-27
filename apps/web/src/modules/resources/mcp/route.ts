import type { PlatformRoute } from '../../../router/routes'
import { Cable } from '@lucide/vue'

export const platform = [
  {
    key: 'mcp',
    group: '资源',
    label: 'MCP 服务',
    icon: Cable,
    order: 30,
    any: ['enterprise.read'],
    requiresSpace: true,
    load: () => import('./pages/platform/index.vue'),
  },
] satisfies PlatformRoute[]
