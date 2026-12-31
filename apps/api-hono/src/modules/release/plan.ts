import { isMatchingPlan } from '@mira/contracts/matching'
import { isToolSet } from '@mira/contracts/tool-binding'
import { supplyMismatch, type SkillEvidence } from '@mira/domain/skill-requirements'
import type { Access } from '../access/public.ts'
import type { Budget } from '../budget/public.ts'
import { Failure, space, type Actor, type Json, type Views } from '../core/public.ts'
import type { Enterprise } from '../enterprise/public.ts'

export type PlanHistory = {
  pinned(a: Actor, author: string, draft: string): Views['MatchingDraftView'] | null
  current(a: Actor, author: string, pin: Views['MatchingDraftView']): boolean
}

type Draft = Views['AgentCandidateView'] | Views['AgentDraftView']
const changed = () => new Failure(409, 'MATCH_PLAN_CHANGED')
const missing = () => new Failure(409, 'MATCH_REQUIREMENTS_MISSING')

// Reviewers inspect the author's frozen plan, never a fresh search in the reviewer's space.
export function planEvidence(
  history: PlanHistory,
  memberFor: (tenantId: string, spaceId: string, memberId: string) => Views['GrantMemberView'] | null,
  access: Access,
  budget: Budget,
  enterprise: Enterprise | null,
  a: Actor,
  draft: Draft,
  config: Json,
) {
  if (!access.config.capabilities.has('creation')) return ''
  const tenantId = a.tenant,
    spaceId = space(a),
    actor = draft.author
  const pin = history.pinned(a, actor, draft.draft_id)
  if (!pin) return ''
  const member = memberFor(tenantId, spaceId, actor)
  if (
    !member ||
    member.identity_epoch !== pin.identity_epoch ||
    member.membership_epoch !== pin.membership_epoch ||
    pin.draft_revision !== draft.draft_rev ||
    !access.configuredForMember(tenantId, actor, [
      'agents.save',
      'creation.plan',
      'capabilities.search',
      'capabilities.describe',
    ])
  )
    throw changed()
  if (!history.current(a, actor, pin)) throw changed()
  const { plan, blocked } = access.content(a, 'creation.plan', pin.content_id)
  if (
    !isMatchingPlan(plan) ||
    plan.planId !== pin.plan_id ||
    !Array.isArray(blocked) ||
    !isToolSet(config.tools)
  )
    throw changed()
  if (plan.state !== 'ready') throw missing()
  if (plan.costE8 > budget.available(a)) throw changed()
  const denied = new Set([...blocked, ...plan.requirements.items.flatMap((r) => r.forbidden)])
  const tools = config.tools
  if (tools.some((t) => denied.has(t.policy.action))) throw changed()
  for (const { ref, digest } of plan.selections) {
    if (
      ref.kind === 'skill' &&
      (!('id' in ref) ||
        !Array.isArray(config.skills) ||
        !config.skills.some((s) => s.id === ref.id && s.version === ref.version))
    )
      throw changed()
    if (
      ref.kind === 'service' &&
      !tools.some((t) => t.serviceId === ref.id && t.version === ref.version && t.serviceDigest === digest)
    )
      throw changed()
  }
  for (const row of plan.requirements.items) {
    if (!row.required) continue
    const match = plan.selections.find((s) => s.requirementId === row.id && s.ref.kind === 'tool')
    const ref = match?.ref
    if (!match || !ref || ref.kind !== 'tool' || !enterprise) throw missing()
    const binding = tools.find(
      (t) =>
        t.serviceId === ref.serviceId &&
        t.version === ref.serviceVersion &&
        t.name === ref.id &&
        t.toolVersion === ref.version &&
        t.definitionDigest === match.digest,
    )
    if (!binding) throw changed()
    const proof: SkillEvidence | undefined = enterprise.supplies(a, spaceId, [binding])[0]
    if (!proof || supplyMismatch(row, plan.requirements.vocabularyRevision, spaceId, proof)) throw missing()
  }
  return pin.plan_id
}
