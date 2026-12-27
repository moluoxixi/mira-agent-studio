import type { AgentConfig } from '@mira/contracts/agents'
import type { Space } from '@mira/domain/types'
import { boundResources } from '@mira/domain/knowledge'

export function egressStamp(t: Space, agent: string, config: AgentConfig) {
  const ids = [
    config.model,
    ...(config.links || []).map((b) => b.id),
    ...boundResources(config).map((b) => {
      const s = t.services.find((s) => s.id === b.id)
      return s?.index?.source || s?.source
    }),
  ]
  return ids.map((id) => {
    const rule = t.egress?.rules.find((r) => r.target === id && (r.all || r.agents.includes(agent)))
    return rule ? [rule.revision, rule.enabled, rule.until > Date.now()] : null
  })
}
