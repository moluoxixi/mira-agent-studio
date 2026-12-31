import { isCapabilityRef, type CapabilityDescription } from '@mira/contracts/capabilities'
import type { DependencyRef, DependencyScope } from '@mira/contracts/dependencies'
import type { MatchingPlan as Plan } from '@mira/contracts/matching'
import type { ActiveService } from '@mira/contracts/mcp'
import type { SkillRequirement } from '@mira/contracts/skills'
import { bindingKey, fromService, isToolSet, type ToolBinding } from '@mira/contracts/tool-binding'
import { matchRequirements, skillIssues } from '@mira/domain/skill-requirements'
import type { Access } from '../access/public.ts'
import type { Capabilities } from '../capabilities/public.ts'
import {
  Database,
  Failure,
  asObject,
  changed,
  choice,
  conflict,
  digest,
  found,
  id,
  list,
  only,
  positive,
  requiredColumn,
  revision,
  shape,
  space,
  string,
  write,
  type Actor,
  type Json,
  type Routes,
  type Views,
} from '../core/public.ts'
import { readEvidence, type Enterprise } from '../enterprise/public.ts'
import type { Agents } from '../release/public.ts'
import { type Deployments } from '../release/public.ts'
import { stamp, type State } from './proposal.ts'
import { CreationStore } from './store.generated.ts'

type Ticket = Views['CreationDependencyView']
type Gap = Plan['gaps'][number]
type Review = { ref: DependencyRef; description: CapabilityDescription; service?: ActiveService }
const ownerRights = [
  'agents.save',
  'agents.draft',
  'creation.read',
  'creation.resume',
  'creation.requestDependency',
]
const scopePurpose = 'creation-dependency'
const resultPurpose = 'creation-delivery'
const kinds = ['skill', 'tool', 'service'] as const
const active = (row: Ticket) => ['assigned', 'requirement', 'submitted'].includes(row.phase)
const eligibleGap = (gap: Gap) => gap.requestable && kinds.some((k) => k === gap.expectedKind)
function projection(item: SkillRequirement): DependencyScope {
  const {
    action,
    effect,
    scope,
    object,
    grain,
    count,
    freshnessSeconds,
    outputs,
    forbidden,
    requiredSource,
  } = item
  const inputs = item.inputs.map((p) => p.name)
  return {
    action,
    effect,
    scope,
    object,
    grain,
    count,
    freshnessSeconds,
    outputs,
    forbidden,
    inputs,
    ...(requiredSource ? { requiredSource } : {}),
    example: Object.fromEntries(inputs.map((name, i) => [name, 'sample_' + (i + 1)])),
  }
}
function reference(value: unknown, kind: string): DependencyRef {
  if (!isCapabilityRef(value) || !('id' in value)) throw Failure.invalid()
  if (kind !== 'skill' && value.kind === 'tool') return value
  if (kind === 'skill' && value.kind === 'skill')
    return { kind: 'skill', id: value.id, version: value.version }
  throw Failure.invalid()
}
function matched(plan: Plan, requirementId: string, kind: string) {
  if (!plan.gaps.some((g) => eligibleGap(g) && g.requirementId === requirementId && g.expectedKind === kind))
    throw conflict()
  const item = plan.requirements.items.find((r) => r.id === requirementId)
  if (!item) throw conflict()
  return item
}
function scopeDigest(plan: Plan, item: SkillRequirement) {
  return digest([plan.requirementRevision, plan.requirements.vocabularyRevision, item])
}
function sameRequirement(a: SkillRequirement, b: SkillRequirement) {
  const identity = (item: SkillRequirement) =>
    digest({ ...item, id: '', version: 0, forbidden: [...item.forbidden].sort() })
  return identity(a) === identity(b)
}
function resultKey(proof: Review) {
  return {
    ref: proof.ref,
    digest: proof.description.definition.digest,
    ...(proof.service ? { serviceDigest: proof.service.digest } : {}),
  }
}

type Plans = { current(a: Actor, creationId: string, planId: string): Plan }

export class CreationDependencies {
  private readonly deployments: Deployments
  readonly #creationStore: CreationStore
  static readonly ROUTES: Routes = { creation: ['requestDependency', 'resume'] }
  readonly db: Database
  readonly access: Access
  readonly agents: Agents
  readonly plans: Plans
  readonly capabilities: Capabilities
  readonly enterprise: Enterprise | null
  constructor(
    db: Database,
    access: Access,
    agents: Agents,
    plans: Plans,
    capabilities: Capabilities,
    enterprise: Enterprise | null,
    deployments: Deployments,
  ) {
    this.deployments = deployments
    this.#creationStore = new CreationStore(db)
    this.db = db
    this.access = access
    this.agents = agents
    this.plans = plans
    this.capabilities = capabilities
    this.enterprise = enterprise
  }
  private root(a: Actor, creationId: string) {
    const actor = a.actor,
      tenantId = a.tenant,
      spaceId = space(a),
      identityEpoch = a.identityEpoch,
      membershipEpoch = this.access.member(a, spaceId)
    const key = { tenantId, spaceId, actor, creationId, identityEpoch, membershipEpoch }
    const row = found(this.#creationStore.creationGet(key))
    if (row.kind !== 'agent') throw Failure.invisible()
    this.access.require(a, 'creation.read')
    this.access.require(a, 'agents.save')
    const state = this.access.content(a, 'creation', row.content_id) as State
    const draft = found(state.draft)
    const base = this.agents.creationDraft(a, draft.agentId, draft.draftId)
    return { key, row, state, draft, base }
  }
  private current(a: Actor, creationId: string, planId: string) {
    const root = this.root(a, creationId)
    // The matching service checks prior adoptions against the current parent and draft revisions.
    const plan = this.plans.current(a, creationId, planId)
    if (!plan.requirements.confirmed || root.draft.revision !== root.base.revision) throw conflict()
    return { ...root, plan }
  }
  private workerRights(kind: string, can: (right: string) => boolean) {
    if (!can('creation.resume') || !can('creation.requestDependency') || !can('capabilities.describe'))
      return false
    if (kind === 'skill') return can('skills.save') && can('skills.list')
    return (
      !!this.enterprise &&
      this.db.enabled('onboarding') &&
      can('onboarding.verifyTools') &&
      can('onboarding.readResult') &&
      can('enterprise.read') &&
      (can('enterprise.tools.manage') || (!can('enterprise.policy.manage') && can('enterprise.admin')))
    )
  }
  private worker(a: Actor, assignee: string, kind: string) {
    const member = found(
      this.deployments.eligibleMember({ tenantId: a.tenant, spaceId: space(a), memberId: assignee }),
    )
    if (!this.workerRights(kind, (right) => this.access.configuredForMember(a.tenant, assignee, [right])))
      throw Failure.forbidden()
    if (a.actor === assignee) {
      const permissions = this.access.permissions(a)
      if (!this.workerRights(kind, (right) => permissions.has(right))) throw Failure.forbidden()
    }
    return member
  }
  private load(a: Actor, dependencyId: string) {
    const row = found(
      this.#creationStore.creationDependency({ tenantId: a.tenant, spaceId: space(a), dependencyId }),
    )
    const membership = this.access.member(a, space(a))
    const owner =
      row.author === a.actor && a.identityEpoch === row.author_epoch && membership === row.author_membership
    const worker =
      row.assignee === a.actor &&
      a.identityEpoch === row.assignee_epoch &&
      membership === row.assignee_membership
    if (!owner && !worker) throw Failure.invisible()
    if (owner) this.root(a, row.creation_id)
    if (worker && !owner) this.requireWorker(a, row)
    return { row, owner, worker }
  }
  private requireWorker(a: Actor, row: Ticket) {
    const member = this.worker(a, row.assignee, row.kind)
    if (member.identity_epoch !== row.assignee_epoch || member.membership_epoch !== row.assignee_membership)
      throw Failure.invisible()
  }
  private origin(a: Actor, row: Ticket) {
    const creator = this.deployments.eligibleMember({
      tenantId: a.tenant,
      spaceId: space(a),
      memberId: row.author,
    })
    if (
      !creator ||
      creator.identity_epoch !== row.author_epoch ||
      creator.membership_epoch !== row.author_membership ||
      !this.access.configuredForMember(a.tenant, row.author, ownerRights)
    )
      throw Failure.invisible()
    const parent = found(
      this.#creationStore.creationGet({
        tenantId: a.tenant,
        spaceId: space(a),
        actor: row.author,
        creationId: row.creation_id,
        identityEpoch: row.author_epoch,
        membershipEpoch: row.author_membership,
      }),
    )
    if (parent.phase === 'cancelled') throw Failure.invisible()
    this.requireWorker(a, row)
  }
  private assign(a: Actor, input: Json) {
    write(input, 'step', 'creationId', 'planId', 'requirementId', 'kind', 'assignee', 'requirementRevision')
    const creationId = id(input, 'creationId'),
      planId = id(input, 'planId'),
      assignee = id(input, 'assignee'),
      requirementId = id(input, 'requirementId'),
      kind = choice(input, 'kind', ...kinds)
    const { plan, row, key } = this.current(a, creationId, planId)
    revision(input, row.revision)
    if (positive(input, 'requirementRevision') !== plan.requirementRevision) throw conflict()
    const requirement = matched(plan, requirementId, kind)
    const worker = this.worker(a, assignee, kind)
    const head = {
      tenantId: a.tenant,
      spaceId: space(a),
      author: a.actor,
      creationId,
      planId,
      requirementId,
      kind,
    }
    if (this.#creationStore.creationOpenDependency(head)) throw conflict()
    const dependencyId = Database.id()
    changed(
      this.#creationStore.creationAssign({
        ...head,
        dependencyId,
        assignee,
        authorEpoch: key.identityEpoch,
        authorMembership: key.membershipEpoch,
        creationRevision: plan.revision,
        draftRevision: plan.draftRevision,
        requirementRevision: plan.requirementRevision,
        assigneeEpoch: worker.identity_epoch,
        assigneeMembership: worker.membership_epoch,
        scopeRef: this.access.putContent(a, scopePurpose, projection(requirement)),
        scopeDigest: scopeDigest(plan, requirement),
        changedMs: Date.now(),
      }),
    )
    return { dependencyId, revision: 1, phase: 'assigned' }
  }

  private page(a: Actor, input: Json) {
    const tenantId = a.tenant,
      spaceId = space(a),
      afterId = 'afterId' in input ? id(input, 'afterId') : ''
    const result: Json = {}
    const identityEpoch = a.identityEpoch,
      membershipEpoch = this.access.member(a, spaceId),
      permissions = this.access.permissions(a)
    const own = 'creationId' in input
    let rows
    if (own) {
      only(input, 'creationId', 'planId', 'afterId')
      const creationId = id(input, 'creationId')
      this.root(a, creationId)
      result.creationId = creationId
      rows = this.#creationStore.creationAuthorPage({
        tenantId,
        spaceId,
        creationId,
        author: a.actor,
        identityEpoch,
        membershipEpoch,
        afterId,
      })
      if ('planId' in input) {
        const planId = id(input, 'planId')
        const { plan, row } = this.current(a, creationId, planId)
        const occupied = new Set(
          this.#creationStore
            .creationOpenGaps({ tenantId, spaceId, author: a.actor, creationId, planId })
            .map((row) => row.requirement_id + '/' + row.kind),
        )
        Object.assign(result, {
          planId,
          revision: row.revision,
          requirementRevision: plan.requirementRevision,
          gaps: plan.gaps.filter(eligibleGap).flatMap((gap) => {
            const kind = gap.expectedKind,
              requirementId = gap.requirementId
            if (occupied.has(requirementId + '/' + kind)) return []
            return [
              {
                requirementId,
                expectedKind: kind,
                reason: gap.reason,
                scope: projection(matched(plan, requirementId, kind)),
              },
            ]
          }),
        })
      }
    } else {
      only(input, 'inbox', 'afterId')
      if (input.inbox !== true) throw Failure.invalid()
      rows = this.#creationStore.creationAssigneePage({
        tenantId,
        spaceId,
        assignee: a.actor,
        identityEpoch,
        membershipEpoch,
        afterId,
      })
    }
    result.items = rows.slice(0, 20).flatMap(({ dependency_id, author, kind, phase, revision }) => {
      if (
        !own &&
        (!this.workerRights(kind, (right) => permissions.has(right)) ||
          !this.access.configuredForMember(a.tenant, author, ownerRights))
      )
        return []
      return [{ dependencyId: dependency_id, revision, phase, kind }]
    })
    if (rows.length > 20) result.next = rows[19].dependency_id
    return result
  }

  private async evidence(a: Actor, ref: DependencyRef): Promise<Review> {
    const description = await this.capabilities.describe(a, ref)
    if (ref.kind === 'skill') return { ref, description }
    const endpoint = found(this.enterprise).endpoint(a)
    const request = this.db.transaction(() => {
      this.access.require(a, 'onboarding.readResult')
      this.access.require(a, 'enterprise.read')
      return {
        ...endpoint.context(a),
        identityEpoch: a.identityEpoch,
        membershipEpoch: this.access.member(a, space(a)),
        op: 'readResult',
        input: { serviceId: ref.serviceId, version: ref.serviceVersion },
      }
    })
    const service = (await endpoint.post('onboarding', request)) as ActiveService
    if (
      service.state !== 'published' ||
      service.version !== ref.serviceVersion ||
      service.serviceId !== ref.serviceId ||
      !Array.isArray(service.tools) ||
      !service.tools.some(
        (t) =>
          t.name === ref.id &&
          t.toolVersion === ref.version &&
          t.definitionDigest === description.definition.digest,
      )
    )
      throw Failure.invisible()
    return { ref, description, service }
  }
  private async prepare(a: Actor, input: Json, step: string) {
    const ref = this.db.transaction(() => {
      this.access.require(a, 'creation.resume')
      if (step !== 'read') this.access.require(a, 'creation.requestDependency')
      const { row, owner, worker } = this.load(a, id(input, 'dependencyId'))
      if (!active(row)) return null
      if (step === 'submit' && worker && row.phase !== 'submitted') {
        this.origin(a, row)
        return reference(input.ref, row.kind)
      }
      if (!owner || row.phase !== 'submitted' || !['accept', 'read'].includes(step)) return null
      const receipt = this.access.content(a, resultPurpose, requiredColumn(row.result_ref))
      return reference(receipt.ref, row.kind)
    })
    return ref ? this.evidence(a, ref) : null
  }
  private compare(a: Actor, row: Ticket, proof: Review) {
    const { plan, base, draft, state, key, row: parent } = this.current(a, row.creation_id, row.plan_id)
    const requirement = matched(plan, row.requirement_id, row.kind)
    if (
      scopeDigest(plan, requirement) !== row.scope_digest ||
      row.creation_revision !== plan.revision ||
      row.draft_revision !== plan.draftRevision
    )
      throw conflict()
    this.origin(a, row)
    this.access.require(a, 'capabilities.describe')
    if (
      !proof.description.access.bind ||
      digest(resultKey(proof)) !==
        digest(this.access.content(a, resultPurpose, requiredColumn(row.result_ref)))
    )
      throw Failure.invisible()
    const { ref, service, description } = proof
    let binding: ToolBinding | undefined
    if (ref.kind === 'skill') {
      const current = this.capabilities.local(a, ref)
      if (!current.access.bind || current.definition.digest !== description.definition.digest)
        throw Failure.invisible()
      const declared = this.agents.dependencySkill(a, { id: ref.id, version: ref.version })
      if (
        plan.requirements.vocabularyRevision !== declared.vocabularyRevision ||
        skillIssues(declared).some((issue) => issue.required) ||
        !declared.items.some((row) => sameRequirement(row, requirement)) ||
        declared.items.some(
          (row) =>
            !plan.requirements.items.some((expected) => sameRequirement(row, expected)) ||
            row.forbidden.some(
              (action) =>
                Array.isArray(base.config.tools) &&
                base.config.tools.some((t) => asObject(asObject(t).policy).action === action),
            ),
        )
      )
        throw conflict()
    } else {
      this.access.require(a, 'onboarding.readResult')
      this.access.require(a, 'enterprise.read')
      if (!service?.canBind) throw Failure.invisible()
      const entry = found(service.tools.find((t) => t.name === ref.id))
      const source = readEvidence(space(a), entry.installation, service.serviceId, entry)
      if (
        !source ||
        matchRequirements(plan.requirements, space(a), { [requirement.id]: source }).some(
          (issue) => issue.id === requirement.id || !issue.id,
        )
      )
        throw conflict()
      binding = fromService(service, entry, space(a))
      const selected = requirement.outputs.map((field) => field.name)
      if (
        selected.some((name) => !entry.fields.some((field) => field.name === name)) ||
        (requirement.effect === 'write' &&
          ['operationId', 'status', 'revision'].some((field) => !selected.includes(field)))
      )
        throw conflict()
      binding.fields = selected
      binding.forbidden = [...new Set(plan.requirements.items.flatMap((r) => r.forbidden))]
      binding.purpose = requirement.object + ' · ' + requirement.grain
      if (!isToolSet([binding])) throw conflict()
    }
    const previewDigest = digest([
      row.dependency_id,
      row.revision,
      row.scope_digest,
      resultKey(proof),
      base.revision,
      parent.revision,
    ])
    return { base, draft, state, key, parent, binding, previewDigest }
  }

  private detail(a: Actor, dependencyId: string, proof: Review | null) {
    const { row, worker, owner } = this.load(a, dependencyId)
    if (!owner) this.origin(a, row)
    const data: Json = {
      dependencyId,
      phase: row.phase,
      revision: row.revision,
      kind: row.kind,
      worker,
      owner,
      scope: this.access.content(a, scopePurpose, row.scope_ref),
      check: active(row) ? 'pending' : 'closed',
    }
    if (row.reason) data.reason = row.reason
    if (owner) {
      Object.assign(data, {
        creationId: row.creation_id,
        planId: row.plan_id,
        requirementId: row.requirement_id,
        assignee: row.assignee,
      })
      if (active(row))
        try {
          if (row.phase === 'submitted') {
            if (!proof) throw Failure.invisible()
            const { previewDigest, binding } = this.compare(a, row, proof)
            const { title, digest: version } = proof.description.definition
            data.result = {
              ref: proof.ref,
              title,
              digest: version,
              previewDigest,
              ...(binding ? { fields: binding.fields } : {}),
            }
            data.check = 'confirmed'
          } else {
            const { plan } = this.current(a, row.creation_id, row.plan_id)
            if (scopeDigest(plan, matched(plan, row.requirement_id, row.kind)) !== row.scope_digest)
              throw conflict()
          }
        } catch (error) {
          if (!(error instanceof Failure)) throw error
          data.check = error.status === 409 ? 'changed' : 'unavailable'
        }
    }
    return data
  }
  private adopt(a: Actor, row: Ticket, proof: Review, input: Json) {
    const { base, draft, state, key, parent, binding, previewDigest } = this.compare(a, row, proof)
    if (string(input, 'previewDigest') !== previewDigest || !base.title) throw conflict()
    if (binding) {
      if (
        !isToolSet(base.config.tools) ||
        !isToolSet([...base.config.tools, binding]) ||
        base.config.tools.some((b) => bindingKey(b) === bindingKey(binding))
      )
        throw conflict()
      base.config.tools.push(binding)
    } else {
      const pin = { id: proof.ref.id, version: proof.ref.version }
      const skills = base.config.skills === undefined ? [] : list(base.config, 'skills', 32)
      if (skills.some((s) => asObject(s).id === pin.id)) throw conflict()
      base.config.skills = [...skills, pin]
    }
    const draftRevision = this.agents.saveCreation(a, {
      agentId: draft.agentId,
      draftId: draft.draftId,
      expectedRevision: base.revision,
      title: base.title,
      config: base.config,
      requestId: id(input, 'requestId'),
    })
    draft.revision = draftRevision
    state.base = stamp(base)
    changed(
      this.#creationStore.creationAppend({
        ...key,
        kind: 'agent',
        phase: parent.phase,
        expectedRevision: parent.revision,
        contentId: this.access.putContent(a, 'creation', state),
        draftId: draft.draftId,
        batch: parent.batch,
        origin: parent.origin_key,
        changedMs: Date.now(),
      }),
    )
    return { draftRevision, creationRevision: parent.revision + 1 }
  }
  private change(a: Actor, input: Json, step: string, proof: Review | null) {
    this.access.require(a, 'creation.resume')
    if (step === 'assign') return this.assign(a, input)
    const dependencyId = id(input, 'dependencyId')
    const { row, worker, owner } = this.load(a, dependencyId)
    revision(input, row.revision)
    if (!active(row)) throw conflict()
    let phase: string,
      reason: string | null = null,
      resultRef = row.result_ref
    let adopted: { draftRevision: number; creationRevision: number } | null = null
    if (step === 'submit' || step === 'return') {
      if (!worker) throw Failure.invisible()
      this.origin(a, row)
      if (row.phase === 'submitted') throw conflict()
      write(input, 'step', 'dependencyId', step === 'submit' ? 'ref' : 'reason')
      if (step === 'return') {
        reason = choice(input, 'reason', 'no_interface', 'needs_definition', 'outside_scope')
        if (reason === 'no_interface' && (row.kind === 'skill' || row.phase === 'requirement'))
          throw Failure.invalid()
        phase = reason === 'no_interface' ? 'requirement' : 'returned'
      } else {
        if (!proof || digest(input.ref) !== digest(proof.ref)) throw conflict()
        this.access.require(a, 'capabilities.describe')
        if (proof.ref.kind === 'skill') this.capabilities.local(a, proof.ref)
        resultRef = this.access.putContent(a, resultPurpose, resultKey(proof))
        phase = 'submitted'
      }
    } else {
      if (!owner) throw Failure.invisible()
      if (step === 'accept') {
        write(input, 'step', 'dependencyId', 'previewDigest')
        if (!proof || row.phase !== 'submitted') throw conflict()
        adopted = this.adopt(a, row, proof, input)
        phase = 'accepted'
      } else {
        write(input, 'step', 'dependencyId')
        if (step === 'decline' && row.phase !== 'submitted') throw conflict()
        phase = step === 'decline' ? 'declined' : 'cancelled'
      }
    }
    changed(
      this.#creationStore.creationAdvance({
        phase,
        resultRef,
        reason,
        acceptedRevision: adopted?.creationRevision ?? null,
        acceptedDraft: adopted?.draftRevision ?? null,
        changedMs: Date.now(),
        tenantId: a.tenant,
        spaceId: space(a),
        dependencyId,
        revision: row.revision,
      }),
    )
    return { dependencyId, phase, revision: row.revision + 1, ...adopted }
  }
  async handle(a: Actor, op: string, input: Json) {
    if (a.node || a.sessionId.startsWith('staff:')) throw Failure.forbidden()
    if (op === 'creation.resume') {
      if (!('dependencyId' in input))
        return this.db.transaction(() => {
          this.access.require(a, op)
          return this.page(a, input)
        })
      shape(input, 'dependencyId')
      const proof = await this.prepare(a, input, 'read').catch((error) => {
        if (error instanceof Failure) return null
        throw error
      })
      return this.db.transaction(() => {
        this.access.require(a, op)
        return this.detail(a, id(input, 'dependencyId'), proof)
      })
    }
    if (op !== 'creation.requestDependency') throw Failure.invisible()
    const step = choice(input, 'step', 'assign', 'submit', 'return', 'cancel', 'decline', 'accept')
    const proof = step === 'submit' || step === 'accept' ? await this.prepare(a, input, step) : null
    return this.access.command(
      a,
      op,
      input,
      () => this.change(a, input, step, proof),
      op,
      (receipt) => {
        this.access.require(a, 'creation.resume')
        this.load(a, id(receipt, 'dependencyId'))
      },
    )
  }
}
