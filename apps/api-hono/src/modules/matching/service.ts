import { isCapabilityRef, type CapabilityDescription, type CapabilityRef } from '@mira/contracts/capabilities'
import {
  isMatchRequest,
  isMatchingPlan,
  type MatchRequest,
  type MatchingPlan,
} from '@mira/contracts/matching'
import { isToolSet } from '@mira/contracts/tool-binding'
import { planCapabilities, type MatchOffer } from '@mira/domain/capability-plan'
import type { Access } from '../access/public.ts'
import type { Budget } from '../budget/public.ts'
import type { Capabilities } from '../capabilities/public.ts'
import type { Catalog } from '../catalog/public.ts'
import {
  Failure,
  amount,
  asObject,
  conflict,
  digest,
  found,
  hash,
  id,
  list,
  positive,
  shape,
  space,
  text,
  type Actor,
  type Database,
  type Json,
  type Routes,
} from '../core/public.ts'
import type { Creation } from '../creation/public.ts'
import { readEvidence, type Enterprise } from '../enterprise/public.ts'
import { Onboarding } from '../onboarding/public.ts'

const purpose = 'creation.plan'
const cap = 40
type Evidence = { ref: CapabilityRef; capabilityId: string; stamp: string }
type Snapshot = { plan: MatchingPlan; evidence: Evidence[] }

export class Matching {
  static readonly ROUTES: Routes = { creation: ['match', 'plan'] }
  private readonly db: Database
  private readonly access: Access
  private readonly budget: Budget
  private readonly source: Capabilities
  private readonly catalog: Catalog
  private readonly creation: Creation
  private readonly enterprise: Enterprise | null

  constructor(
    db: Database,
    access: Access,
    budget: Budget,
    source: Capabilities,
    catalog: Catalog,
    creation: Creation,
    enterprise: Enterprise | null,
  ) {
    this.db = db
    this.access = access
    this.budget = budget
    this.source = source
    this.catalog = catalog
    this.creation = creation
    this.enterprise = enterprise
  }

  private context(a: Actor, creationId: string) {
    const key = this.creation.planScope(a, creationId)
    const creation = this.creation.planning(a, creationId)
    return { key, creation, row: this.creation.latestPlan(key) }
  }
  private snapshot(a: Actor, creationId: string, planId?: string) {
    for (const right of [purpose, 'capabilities.search', 'capabilities.describe'])
      this.access.require(a, right)
    const { row, creation, key } = this.context(a, creationId)
    if (!row || (planId && row.plan_id !== planId)) throw Failure.invisible()
    const snapshot = this.access.content(a, purpose, row.content_id)
    const plan = snapshot.plan
    if (
      !isMatchingPlan(plan) ||
      plan.creationId !== creationId ||
      row.plan_id !== plan.planId ||
      row.requirement_revision !== plan.requirementRevision ||
      row.creation_revision !== plan.revision ||
      row.draft_revision !== plan.draftRevision ||
      !Array.isArray(snapshot.evidence)
    )
      throw Failure.unavailable()
    let revision = plan.revision,
      draft = plan.draftRevision
    if (creation.revision !== revision)
      for (const step of this.creation.adoptions(key, plan.planId)) {
        if (step.accepted_revision !== ++revision || step.accepted_draft !== ++draft) throw conflict()
      }
    if (creation.revision !== revision || creation.draftRevision !== draft) throw conflict()
    for (const { ref, digest: stamp } of plan.selections) {
      if (ref.kind !== 'skill') continue
      const asset = this.source.local(a, ref)
      if (!asset.access.bind || asset.definition.digest !== stamp) throw Failure.invisible()
    }
    return { plan, evidence: snapshot.evidence } satisfies Snapshot
  }
  current(a: Actor, creationId: string, planId: string) {
    return this.snapshot(a, creationId, planId).plan
  }

  async read(a: Actor, creationId: string, planId?: string) {
    const load = () => this.snapshot(a, creationId, planId)
    const { plan, evidence } = this.db.transaction(load)
    const live = await this.source.lookup(
      a,
      evidence.map((e) => e.ref),
    )
    return this.db.transaction(() => {
      const latest = load().plan
      if (latest.planId !== plan.planId) throw conflict()
      for (const fact of evidence) {
        const visible = found(live.get(fact.capabilityId))
        if (digest(visible) !== fact.stamp) throw conflict()
      }
      if (plan.costE8 > this.budget.available(a)) throw conflict()
      return latest
    })
  }

  private async offers(a: Actor, items: CapabilityDescription[]) {
    const authorized = new Map<string, Json>()
    const result: MatchOffer[] = []
    if (!items.length) return result
    const enterprise = found(this.enterprise)
    const endpoint = enterprise.endpoint(a)
    const gateway = new Onboarding(this.db, this.access, enterprise)
    for (const item of items) {
      if (item.ref.kind !== 'tool') throw Failure.invalid()
      const { serviceId, serviceVersion: version } = item.ref
      const key = serviceId + ':' + version
      let service = authorized.get(key)
      if (!service) {
        service = await gateway.handle(a, 'onboarding.readResult', { serviceId, version })
        if (service.state !== 'published' || service.serviceId !== serviceId || service.version !== version)
          throw conflict()
        authorized.set(key, service)
      }
      const tool = found(
        list(service, 'tools', 8)
          .map(asObject)
          .find(
            (t) =>
              t.name === ('id' in item.ref ? item.ref.id : null) &&
              t.toolVersion === item.ref.version &&
              t.definitionDigest === item.definition.digest,
          ),
      )
      if (item.access.bind && service.canBind !== true) throw conflict()
      const proof = readEvidence(space(a), endpoint.client, serviceId, tool)
      const data = tool.business ? asObject(tool.business) : {}
      const choices = new Map<string, string[]>()
      if (proof)
        for (const entry of list(tool, 'parameters', 12)) {
          const parameter = asObject(entry)
          choices.set(
            id(parameter, 'name'),
            list(parameter, 'choices', 24).map((value) => id({ value }, 'value')),
          )
        }
      result.push({
        item,
        proof,
        choices,
        incomplete: data.complete === false,
        pageSize: proof ? positive(data, 'pageSize') : 1,
        price: proof ? amount(data, 'costE8') : 0,
        basis: proof && 'basis' in data ? text(data, 'basis', 96) : '',
      })
    }
    return result
  }

  private async retrieve(a: Actor, input: MatchRequest) {
    if (!input.requirements.items.length) {
      if (input.candidates?.length) throw Failure.invalid()
      return { items: [], partial: false, questions: [] }
    }
    const page = await this.catalog.search(
      a,
      {
        query: input.query,
        purpose: 'match',
        kind: 'tool',
        pageSize: cap,
        requestId: input.requestId,
      },
      input.candidates?.length ? 'preferred' : 'required',
    )
    const requested = input.candidates?.map(digest)
    const items = requested ? page.items.filter((i) => requested.includes(digest(i.ref))) : page.items
    if (requested && items.length !== requested.length) throw Failure.invalid()
    return { items, partial: page.coverage === 'partial' || !!page.next, questions: page.questions }
  }

  // A similar name or an unrelated skill already on the draft does not close a hand-off.
  private confirmed(a: Actor, ctx: ReturnType<Matching['context']>, plan: MatchingPlan) {
    const { config } = ctx.creation
    for (const need of plan.needs) {
      const { requirementId, expectedKind: kind } = need
      if (kind !== 'skill' && kind !== 'service') continue
      const ticket = this.creation.confirmed(ctx.key, requirementId, kind)
      if (!ticket?.result_ref) continue
      const prior = this.access.content(a, purpose, ticket.content_id).plan
      const row = plan.requirements.items.find((r) => r.id === requirementId)
      if (
        !row ||
        !isMatchingPlan(prior) ||
        prior.requirements.vocabularyRevision !== plan.requirements.vocabularyRevision ||
        !prior.needs.some((n) => digest(n) === digest(need)) ||
        !prior.requirements.items.some((r) => digest(r) === digest(row))
      )
        continue
      const result = this.access.content(a, 'creation-delivery', ticket.result_ref)
      const ref = result.ref
      if (!isCapabilityRef(ref) || !('id' in ref)) throw Failure.unavailable()
      const common = { requirementId, calls: 0, costE8: 0, inputs: row.inputs, outputs: row.outputs }
      if (kind === 'skill' && ref.kind === 'skill') {
        if (
          !Array.isArray(config.skills) ||
          !config.skills.some((s) => s.id === ref.id && s.version === ref.version)
        )
          continue
        const item = this.source.local(a, ref)
        if (!item.access.bind || item.definition.digest !== result.digest) throw Failure.invisible()
        plan.selections.push({
          ...common,
          ref,
          digest: item.definition.digest,
          title: item.description.title,
        })
      } else if (kind === 'service' && ref.kind === 'tool') {
        const selected = plan.selections.find(
          (s) => s.requirementId === requirementId && s.ref.kind === 'tool',
        )
        if (
          !selected ||
          digest(selected.ref) !== digest(ref) ||
          selected.digest !== result.digest ||
          !isToolSet(config.tools) ||
          !config.tools.some(
            (t) =>
              t.serviceId === ref.serviceId &&
              t.version === ref.serviceVersion &&
              t.name === ref.id &&
              t.toolVersion === ref.version &&
              t.definitionDigest === result.digest &&
              t.serviceDigest === result.serviceDigest,
          )
        )
          continue
        plan.selections.push({
          ...common,
          ref: { kind: 'service', id: ref.serviceId, version: ref.serviceVersion },
          digest: id(result, 'serviceDigest'),
          title: need.title,
        })
      } else throw Failure.unavailable()
      plan.gaps = plan.gaps.filter((g) => g.requirementId !== requirementId || g.expectedKind !== kind)
    }
    if (!plan.questions.length)
      plan.state = plan.gaps.length ? (plan.selections.length ? 'partial' : 'missing') : 'ready'
  }

  async handle(a: Actor, op: string, input: Json) {
    const creationId = id(input, 'creationId')
    if (op === purpose) {
      shape(input, 'creationId', ...('planId' in input ? ['planId'] : []))
      return this.read(a, creationId, 'planId' in input ? id(input, 'planId') : undefined)
    }
    if (op !== 'creation.match' || !isMatchRequest(input)) throw Failure.invalid()
    const guard = () => {
      for (const right of [op, purpose, 'capabilities.search', 'capabilities.describe'])
        this.access.require(a, right)
      const current = this.context(a, creationId)
      if (current.creation.revision !== input.expectedRevision) throw conflict()
      return current
    }
    const before = this.db.transaction(guard)
    const { items, partial, questions } = await this.retrieve(a, input)
    const offers = await this.offers(a, items)
    const receipt = this.access.command(a, op, input, () => {
      const current = guard()
      const { key, creation, row } = current
      if (key.membershipEpoch !== before.key.membershipEpoch || row?.plan_id !== before.row?.plan_id)
        throw conflict()
      const planId = hash('match', a.tenant, key.spaceId, a.actor, creationId, input.requestId, digest(input))
      const requirementRevision = (row?.requirement_revision ?? 0) + 1
      const plan: MatchingPlan = {
        creationId,
        planId,
        requirementRevision,
        ruleRevision: 1,
        requirements: input.requirements,
        revision: creation.revision,
        draftRevision: creation.draftRevision,
        query: input.query,
        maxCostE8: input.maxCostE8,
        needs: input.needs ?? [],
        ...(input.candidates ? { candidates: input.candidates } : {}),
        ...planCapabilities(
          input,
          key.spaceId,
          offers,
          this.budget.available(a),
          creation.blocked,
          partial,
          questions,
        ),
      }
      if (plan.needs.length) this.confirmed(a, current, plan)
      if (!isMatchingPlan(plan)) throw Failure.unavailable()
      const evidence = items.map((item) => ({
        capabilityId: item.capabilityId,
        ref: item.ref,
        stamp: digest(item),
      }))
      const contentId = this.access.putContent(a, purpose, {
        plan,
        evidence,
        blocked: [...creation.blocked].sort(),
      })
      this.creation.recordPlan(key, requirementRevision, planId, creation, contentId)
      return { planId }
    })
    return this.read(a, creationId, receipt.planId)
  }
}
