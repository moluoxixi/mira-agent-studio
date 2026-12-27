import { isMatchingPlan } from '@mira/contracts/matching'
import { isToolSet } from '@mira/contracts/tool-binding'
import { supplyMismatch, type SkillEvidence } from '@mira/domain/skill-requirements'
import type { Db03Access } from '../access/public.ts'
import type { Db03Budget } from '../budget/public.ts'
import type { Db03Enterprise } from '../enterprise/public.ts'
import { Failure, space, type Db03Actor, type Database, type Json, type Views } from '../core/public.ts'

type Draft = Views['AgentCandidateView'] | Views['AgentDraftView']
const changed = () => new Failure(409, 'MATCH_PLAN_CHANGED')
const missing = () => new Failure(409, 'MATCH_REQUIREMENTS_MISSING')

// Reviewers inspect the author's frozen plan, never a fresh search in the reviewer's space.
export function planEvidence(
  db: Database,
  access: Db03Access,
  budget: Db03Budget,
  enterprise: Db03Enterprise | null,
  a: Db03Actor,
  draft: Draft,
  config: Json,
) {
  if (!db.enabled('creation')) return ''
  const tenantId = a.tenant,
    spaceId = space(a),
    actor = draft.author
  const pin = db.creation.matchingDraft({ tenantId, spaceId, actor, draftId: draft.draft_id })
  if (!pin) return ''
  const member = db.release.grantMember({ tenantId, spaceId, memberId: actor })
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
  const current = db.creation.creationGet({
    tenantId,
    spaceId,
    actor,
    creationId: pin.creation_id,
    identityEpoch: pin.identity_epoch,
    membershipEpoch: pin.membership_epoch,
  })
  if (!current || current.revision !== pin.creation_revision || current.phase === 'cancelled') throw changed()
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
