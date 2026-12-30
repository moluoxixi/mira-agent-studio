import type { PlatformRoute } from '../../../router/routes'
import { agentTabs } from './permission.ts'
import { Bot } from '@lucide/vue'

export const platform = [
  {
    key: 'agents',
    detail: (parts, can, space) => {
      const [tab, , version] = parts
      if (tab === 'new' || tab === 'edit')
        return (
          !!space &&
          can('agents.save') &&
          (tab === 'new'
            ? parts.length === 1 ||
              (parts.length === 3 &&
                /^[1-9]\d*$/.test(version) &&
                Number.isSafeInteger(Number(version)) &&
                can('capabilities.describe') &&
                can('catalog.resolve'))
            : parts.length === 3 && can('agents.draft'))
        )
      if (!agentTabs(can, space).some((item) => item.key === tab)) return false
      return (
        parts.length === 1 ||
        (tab === 'grants' && /^[1-9]\d*$/.test(version) && can('grants.issue') && can('agents.list'))
      )
    },
    group: '工作台',
    label: 'Agent 中心',
    keywords: '助手 智能体',
    order: 10,
    icon: Bot,
    any: [
      'agents.available',
      'agents.list',
      'agents.curate',
      'agents.save',
      'grants.list',
      'grants.sponsors',
      'bindings.list',
      'deployments.list',
    ],
    load: () => import('./pages/db03/index.vue'),
  },
] satisfies PlatformRoute[]
