import type { AgentConfig } from '@mira/contracts/agents'
import { environmentsOf, harnessNames, sandboxNames } from '@mira/domain/execution'
import { libraryBindings } from '@mira/domain/knowledge'
import { selectedMcp } from '@mira/domain/mcp-bindings'
import type { Space } from '@mira/domain/types'

type Resources = Pick<
  Space,
  'prompts' | 'skills' | 'mcpServers' | 'services' | 'environments' | 'agents' | 'directory'
>

// A release stores the role text and references. Names and availability are
// resolved from today's authorized team view, never from a different team's cache.
export function releaseBindings(team: Resources, config: AgentConfig) {
  const soul = config.soul
  const env = environmentsOf(team).find((e) => e.id === (config.environment || 'standard'))
  const groups = selectedMcp(team, config)
  return {
    'Soul 版本': soul
      ? (team.prompts?.find((p) => p.id === soul.id)?.name || '角色快照') + ' v' + soul.v
      : '自定义正文',
    运行环境: env
      ? [
          env.name,
          env.sandbox ? sandboxNames[env.sandbox] : '团队沙箱',
          harnessNames[env.engine],
          env.enabled ? '' : '已停用',
        ]
          .filter(Boolean)
          .join(' · ')
      : '环境不可用',
    Skills: config.skills
      .map((b) => (team.skills.find((s) => s.id === b.id)?.name || '技能不可用') + ' v' + b.v)
      .join('、'),
    MCP: groups
      .map(
        (group) =>
          group.name +
          ' · ' +
          group.items.map((item) => item.label + (item.issue ? '（' + item.issue + '）' : '')).join('、'),
      )
      .join('\n'),
    知识库: libraryBindings(config, team.services)
      .map((b) => team.services.find((s) => s.id === b.id)?.name || '知识库不可用')
      .join('、'),
    '协作 Agent': (config.links || [])
      .map((l) =>
        [
          team.agents.find((a) => a.id === l.id)?.draft.name ||
            team.directory?.find((a) => a.id === l.id)?.name ||
            '不可用',
          l.v < 100000 ? 'v' + l.v : '外部版本',
          l.brief,
          l.requireLookup ? '须独立查询' : '',
          l.review ? '需人工确认' : '',
        ]
          .filter(Boolean)
          .join(' · '),
      )
      .join('\n'),
  }
}

export function trialSummary(completed: { rating?: 'good' | 'bad' }[]) {
  const total = completed.length
  const good = completed.filter((r) => r.rating === 'good').length
  const bad = completed.filter((r) => r.rating === 'bad').length
  return { total, good, bad, unrated: total - good - bad }
}
