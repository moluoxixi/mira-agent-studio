import type { PlatformRoute } from '../../../router/routes'
import { MessagesSquare } from '@lucide/vue'

export const platform = [
  {
    key: 'chat',
    detail: (parts, can) =>
      parts[0] === 'job'
        ? parts.length === 2 && can('jobs.read')
        : parts.length >= 2 && can('jobs.submit') && can('agents.available'),
    group: '工作台',
    label: '对话工作台',
    order: 20,
    icon: MessagesSquare,
    any: ['jobs.submit', 'jobs.read'],
    load: () => import('./pages/db03/index.vue'),
  },
] satisfies PlatformRoute[]
