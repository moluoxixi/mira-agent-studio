import type { Agent } from '@mira/domain/types'
import { liveOf } from '@mira/domain/types'
import { selectedFor, type McpEntry } from '@mira/domain/mcp-bindings'

export function serverUsage(entry: McpEntry, agents: Agent[]) {
  return agents.flatMap((agent) => {
    const release = liveOf(agent)
    const pilot = agent.pilot && agent.releases.find((r) => r.v === agent.pilot?.v)
    const live = release ? selectedFor(release.config, entry).length : 0
    const draft = selectedFor(agent.draft, entry).length
    const test = pilot ? selectedFor(pilot.config, entry).length : 0
    return live || draft || test ? [{ agent, draft, live, test }] : []
  })
}
