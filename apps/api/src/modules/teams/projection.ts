import { routeServer } from '@mira/domain/mcp-servers'
import { isLibrary, libraryGrant } from '@mira/domain/knowledge'
import { projectedLibrary } from '../library-access/public.ts'
import { canPublish, isEditor, serving, type TestProof, type Space } from '@mira/domain/types'
import type { Member } from '@mira/contracts/identity'
import { canUse } from '../../domain/core.ts'
import { visible as employeeVisible } from '../../domain/staff-access.ts'
import { projectSkills } from '../skills/public.ts'

export function projectSpace(space: Space, me: Member, operator = false, skillIndexOnly = false) {
  const accessible = new Map(
    space.employees?.filter((e) => employeeVisible(me, e)).map((e) => [e.id, e.code]),
  )
  if (me.role !== 'owner') delete space.environmentHistory
  else if (!operator && space.environmentHistory)
    space.environmentHistory = space.environmentHistory.map(({ sandbox, image, ...entry }) => entry)
  if (space.environments && !(operator && me.role === 'owner')) {
    space.environments = space.environments.map(({ sandbox, image, ...settings }) => settings)
  }
  space.services = space.services
    .filter(
      (s) =>
        !isLibrary(s) ||
        (!s.conflict &&
          !s.policy?.retired &&
          ((me.role === 'owner' && !s.homeTeam) || libraryGrant(s, me).level !== 'none')),
    )
    .map((s) => (isLibrary(s) ? projectedLibrary(s, me) : s))
  if (me.role !== 'owner') {
    delete space.toolDrafts
    space.services = space.services.map(({ api, apiHistory: _, ...s }) =>
      api ? { ...s, managedApi: true } : s,
    )
  }
  delete space.employees
  delete space.business
  delete space.egress
  space.members = space.members.map(({ id, name, role, digital }) => ({
    id,
    name,
    role,
    ...(digital ? { digital: true, staffVisible: accessible.has(id), staffCode: accessible.get(id) } : {}),
  }))
  // Never send draft prompts, private Skill text or deployment secrets to end users.
  if (!canPublish(me.role)) space.quotas = space.quotas?.filter((q) => q.scope === 'member' && q.id === me.id)
  if (me.role !== 'owner') delete space.absences
  if (isEditor(me.role)) {
    space.reviews = space.reviews?.filter((r) => canPublish(me.role) || r.user === me.id)
    // A proof may contain legacy differences or the original test definition.
    // Read details through the scoped review endpoint, never through state.
    const summary = (proof?: TestProof) => {
      if (proof)
        proof.checks = proof.checks.map(({ id, runId, passed, required, stamp }) => ({
          id,
          runId,
          passed,
          required,
          stamp,
        }))
    }
    for (const review of space.reviews || []) summary(review.proof)
    for (const agent of space.agents) for (const release of agent.releases) summary(release.proof)
    for (const a of space.agents) if (a.pilot?.members.includes(me.id)) a.live = a.pilot.v
    space.prompts = space.prompts?.filter((p) => p.scope === 'team' || p.owner === me.id)
    space.skills = projectSkills(space.skills, me, skillIndexOnly)
    return space
  }
  space.prompts = []
  space.reviews = []
  space.directory = []
  space.agents = space.agents
    .filter((a) => canUse(a, me))
    .map((a) => {
      const r = serving(a, me.id)!
      const config = {
        ...r.config,
        services: r.config.services.map((link) =>
          !link.via
            ? link
            : {
                ...link,
                via: link.via.map((route) => {
                  const server = routeServer(space, link, route.id)
                  return {
                    ...route,
                    view: { name: server?.name || 'MCP 服务不可用', enabled: !!server?.enabled },
                  }
                }),
              },
        ),
        prompt: '',
        soul: undefined,
        skills: [],
        links: r.config.links?.map((l) => ({ ...l, brief: '' })),
      }
      return {
        ...a,
        live: r.v,
        pilot: undefined,
        revoked: undefined,
        checks: undefined,
        checkRev: undefined,
        draft: config,
        releases: [
          { ...r, config, note: '', members: [], score: undefined, runId: undefined, proof: undefined },
        ],
        updated: r.at,
      }
    })
  delete space.mcpServers
  space.members = [{ id: me.id, name: me.name, role: me.role }]
  space.skills = []
  space.services = space.services
    .filter(
      (s) =>
        (isLibrary(s) && s.knowledgeAccess !== 'none') ||
        space.agents.some((a) => a.draft.services.some((b) => b.id === s.id)),
    )
    .map((s) => {
      if (isLibrary(s)) return s
      const granted = s.allowed.filter((id) =>
        space.agents.some((a) => a.draft.services.some((b) => b.id === s.id && b.caps.includes(id))),
      )
      return {
        ...s,
        removedCaps: undefined,
        grantsRev: undefined,
        document: undefined,
        documents: undefined,
        allowed: granted,
        capabilities: s.capabilities.filter((c) => granted.includes(c.id)),
      }
    })
  return space
}
