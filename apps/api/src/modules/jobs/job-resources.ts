import { closedPostSkill } from '../../domain/impact-pins.ts'
import { boundResources, isLibrary } from '@mira/domain/knowledge'
import type { AgentConfig } from '@mira/contracts/agents'
import type { Space } from '@mira/domain/types'
import type { WorkItem } from '@mira/domain/web'
import { bindingStamp, fingerprint } from '../../domain/core.ts'
import { skillMatchesAgent } from '@mira/domain/skill-access'

// Library revisions have their own history/current policy. The stamp below covers
// derived text from the remaining capabilities, including nested assistants.
export function resourceStamp(
  team: Space,
  owner: string,
  agent: string,
  config: AgentConfig,
  post = false,
  depth = 0,
): string {
  const member = team.members.find((m) => m.id === owner)
  const skills = config.skills.flatMap((b) => {
    const skill = team.skills.find((s) => s.id === b.id)
    if (closedPostSkill(skill)) return []
    if (skill?.employeeIds?.length && !(post && skill.employeeIds.includes(owner))) return []
    return [
      [
        b.id,
        skill?.enabled,
        skill?.scope,
        skill && skillMatchesAgent(skill, agent),
        skill?.versions.some((v) => v.v === b.v),
        skill?.employeeIds?.includes(owner),
        team.business?.stops.some((s) => s.kind === 'share' && s.key === b.id) || false,
      ],
    ]
  })
  const services = boundResources(config).flatMap((b) => {
    const service = team.services.find((s) => s.id === b.id)
    if (service && isLibrary(service)) return []
    return b.caps.map((id) => {
      const rule = team.business?.rules.find((r) => r.service === b.id && r.tool === id)
      return [service && bindingStamp(team, service, id, b), rule?.revision, rule && rule.until > Date.now()]
    })
  })
  const peers = (config.links || []).map((l) => {
    const a = team.agents.find((a) => a.id === l.id)
    const entry = a?.releases.find((r) => r.v === l.v)
    return entry && depth < 2
      ? [a?.revoked?.includes(owner), resourceStamp(team, owner, l.id, entry.config, post, depth + 1)]
      : team.directory?.find((d) => d.id === l.id)?.v
  })
  return fingerprint([member?.digital ? owner : member?.access, member?.role, skills, services, peers])
}

export function jobResourcesVisible(team: Space, j: WorkItem, viewer?: string) {
  if (!j.resourceStamp) return true
  const config = team.agents.find((a) => a.id === j.agent)?.releases.find((r) => r.v === j.v)?.config
  if (!config || !team.members.some((m) => m.id === j.owner)) return false
  if (j.resourceStamp !== resourceStamp(team, j.owner, j.agent, config, j.assignment?.lane === 'post'))
    return false
  // A business reviewer may see the request for the tool explicitly assigned
  // to them. A previous result cannot be attached to an unrelated review.
  for (const step of j.progress?.steps || []) {
    if (step.kind !== 'operation' || !step.service || !step.tool) continue
    const rule = team.business?.rules.find((r) => r.service === step.service && r.tool === step.tool)
    if (!rule) continue
    if (!rule.enabled || rule.until <= Date.now() || !rule.people.includes(j.owner)) return false
    if (j.assignment?.lane === 'personal' && !rule.people.includes(j.assignment.by)) return false
    if (
      viewer &&
      viewer !== j.owner &&
      viewer !== j.assignment?.by &&
      !rule.people.includes(viewer) &&
      !((step.status === 'review' || step.outcome === 'unavailable') && rule.approvers.includes(viewer))
    )
      return false
  }
  return true
}
