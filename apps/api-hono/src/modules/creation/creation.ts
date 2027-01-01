import { isBrief, restrictedActions, retainedLimits } from '@mira/contracts/agent-brief'
import type { AgentSample } from '@mira/contracts/agent-studio'
import type { CreationReceipt } from '@mira/contracts/creation'
import type { Access } from '../access/public.ts'
import type { Budget } from '../budget/public.ts'
import { plain, type Content } from '../content/public.ts'
import type { Views } from '../core/public.ts'
import {
  Failure,
  amount,
  asObject,
  changed,
  choice,
  conflict,
  digest,
  found,
  hash,
  id,
  positive,
  revision,
  shape,
  space,
  string,
  write,
  type Actor,
  type Database,
  type Json,
  type Routes,
} from '../core/public.ts'
import { management } from '../enterprise/public.ts'
import type { ModelBinding, ModelService } from '../model/public.ts'
import type { Agents } from '../release/public.ts'
import {
  decision,
  fields,
  goal,
  initial,
  mcpSuggestion,
  prompt,
  stamp,
  suggestions,
  updateBrief,
  type Base,
  type State,
} from './proposal.ts'
import {
  checkSkillVersion,
  chooseFiles,
  fileSuggestions,
  outdatedSkill,
  rememberSkill,
  type SkillBase,
} from './skill.ts'
import { CreationStore } from './store.generated.ts'

type PlanScope = ReturnType<Creation['planScope']>
type Head = Views['CreationGetView']
type Session = { creationId: string; row: Head; state: State; base?: Base; skill?: SkillBase }
function draftId(state: State) {
  // MCP has no saved draft. Scope pending deliveries to the same reviewed request.
  if (state.kind === 'mcp') return 'mcp:' + digest({ goal: state.goal, forbidden: state.forbidden })
  return state.draft?.draftId ?? state.skillDraft?.id ?? null
}
function outdated({ base, skill, state }: Session) {
  if (skill) return outdatedSkill(skill, found(state.skillDraft))
  return base?.revision !== state.draft?.revision
}
type Phase = 'editing' | 'reserved' | 'generating' | 'completed' | 'cancelled'

export class Creation {
  readonly #creationStore: CreationStore
  static readonly ROUTES: Routes = { creation: ['start', 'read', 'revise', 'cancel', 'generate', 'accept'] }
  private readonly db: Database
  private readonly access: Access
  private readonly budget: Budget
  private readonly models: ModelService
  private readonly agents: Agents
  private readonly content: Content

  constructor(
    db: Database,
    access: Access,
    budget: Budget,
    models: ModelService,
    agents: Agents,
    content: Content,
  ) {
    this.#creationStore = new CreationStore(db)
    this.db = db
    this.access = access
    this.budget = budget
    this.models = models
    this.agents = agents
    this.content = content
  }

  async handle(a: Actor, op: string, input: Json) {
    const creationId = id(input, 'creationId')
    if (op === 'creation.read')
      return this.db.transaction(() => {
        shape(input, 'creationId')
        this.access.require(a, op)
        return this.progress(a, this.load(a, creationId))
      })
    const receipt = this.access.command(
      a,
      op,
      input,
      () => this.change(a, op, input, creationId),
      op,
      () => this.load(a, creationId),
    )
    if (op === 'creation.generate' && input.step === 'send') await this.send(a, receipt)
    return receipt
  }

  planScope(a: Actor, creationId: string) {
    const spaceId = space(a)
    return {
      tenantId: a.tenant,
      actor: a.actor,
      spaceId,
      creationId,
      identityEpoch: a.identityEpoch,
      membershipEpoch: this.access.member(a, spaceId),
    }
  }
  private target(a: Actor, state: State) {
    if (state.kind === 'skill') this.access.require(a, 'skills.save')
    if (state.kind === 'mcp') {
      if (!this.db.enabled('onboarding')) throw Failure.unavailable()
      this.access.require(a, 'onboarding.verifyTools')
      if (!management(this.access.permissions(a)).has('tools.manage')) throw Failure.forbidden()
    }
    if (state.kind !== 'agent') return
    this.access.require(a, 'agents.save')
    const draft = found(state.draft)
    return this.agents.creationDraft(a, draft.agentId, draft.draftId)
  }
  private load(a: Actor, creationId: string): Session {
    const row = found(this.#creationStore.creationGet(this.planScope(a, creationId)))
    const state = this.access.content(a, 'creation', row.content_id) as State
    if (row.kind !== state.kind || (row.origin_key && !row.billing)) throw Failure.unavailable()
    return {
      creationId,
      row,
      state,
      base: this.target(a, state),
      skill: state.skillDraft && this.content.skillDraft(a, state.skillDraft.id),
    }
  }
  verifySample(a: Actor, agent: string, sample: AgentSample) {
    this.access.require(a, 'creation.read')
    const { creationId, batch, index } = found(sample.origin)
    const progress: Json = this.progress(a, this.load(a, creationId))
    if (
      progress.kind !== 'agent' ||
      asObject(progress.draft).agentId !== agent ||
      progress.batch !== batch ||
      !['ready', 'completed'].includes(String(progress.state)) ||
      !progress.support
    )
      throw Failure.mismatch()
    const rows = asObject(progress.support).samples
    if (
      !Array.isArray(rows) ||
      rows[index]?.question !== sample.question ||
      rows[index]?.contains !== sample.contains
    )
      throw Failure.mismatch()
  }
  planning(a: Actor, creationId: string) {
    this.access.require(a, 'creation.read')
    const session = this.load(a, creationId)
    const { row, base, state } = session
    if (!base || state.kind !== 'agent') throw Failure.invisible()
    // An unchanged model answer finishes without appending a synthetic decision.
    // Use the same authorized projection as the editor, including stale and expired states.
    const status = this.progress(a, session).state
    if (status !== 'editing' && status !== 'completed') throw conflict()
    const blocked = new Set<string>(restrictedActions(state.forbidden))
    if (isBrief(base.config.brief)) for (const action of base.config.brief.restrictions) blocked.add(action)
    return { revision: row.revision, draftRevision: base.revision, blocked, config: base.config }
  }

  private append(
    a: Actor,
    creationId: string,
    expectedRevision: number,
    state: State,
    phase: Phase,
    batch: number | null = null,
    origin: string | null = null,
  ): CreationReceipt {
    const contentId = this.access.putContent(a, 'creation', state)
    changed(
      this.#creationStore.creationAppend({
        ...this.planScope(a, creationId),
        expectedRevision,
        kind: state.kind,
        contentId,
        draftId: state.kind === 'mcp' && !batch ? null : draftId(state),
        phase,
        batch,
        origin,
        changedMs: Date.now(),
      }),
    )
    return {
      creationId,
      revision: expectedRevision + 1,
      ...(state.draft && { draft: state.draft }),
      ...(state.skillDraft && { skillDraft: state.skillDraft }),
      ...(batch && origin && { batch, origin }),
    }
  }
  private change(a: Actor, op: string, input: Json, creationId: string): CreationReceipt {
    if (op === 'creation.start') {
      const state = initial(input),
        base = this.target(a, state)
      if (base) {
        if (state.draft?.revision !== base.revision) throw conflict()
        if (isBrief(base.config.brief))
          state.forbidden = plain(
            retainedLimits(base.config.brief.forbidden, state.forbidden, state.goal),
            1024,
          )
        state.base = stamp(base)
      }
      if (state.skillDraft) {
        const skill = this.content.skillDraft(a, state.skillDraft.id)
        if (outdatedSkill(skill, state.skillDraft)) throw conflict()
        rememberSkill(state, skill)
      }
      return this.append(a, creationId, 0, state, 'editing')
    }
    const session = this.load(a, creationId)
    const { row, state, base, skill } = session
    revision(input, row.revision)
    if (row.phase === 'cancelled') throw conflict()
    if (op === 'creation.cancel') {
      write(input, 'creationId')
      if (row.billing === 'held') this.budget.releaseUnsent(a, found(row.origin_key))
      return this.append(a, creationId, row.revision, state, 'cancelled', row.batch, row.origin_key)
    }
    if (op === 'creation.revise') {
      write(
        input,
        'creationId',
        'goal',
        'forbidden',
        ...(base ? ['draftRevision'] : skill ? ['draftRevision', 'draftDigest', 'keepSuggestions'] : []),
      )
      if (row.billing === 'sent') throw new Failure(409, 'DELIVERY_UNKNOWN')
      if (skill) {
        checkSkillVersion(input, skill)
        rememberSkill(state, skill)
        if ('keepSuggestions' in input) {
          const next = goal(input)
          if (
            input.keepSuggestions !== true ||
            state.goal !== next.goal ||
            state.forbidden !== next.forbidden
          )
            throw Failure.invalid()
          const values = fileSuggestions(this.answer(a, session), state, skill)
          return this.append(
            a,
            creationId,
            row.revision,
            state,
            values.length ? 'generating' : 'completed',
            row.batch,
            row.origin_key,
          )
        }
      }
      if (row.billing === 'held') this.budget.releaseUnsent(a, found(row.origin_key))
      if (state.draft && base) {
        if (amount(input, 'draftRevision') !== base.revision) throw conflict()
        const current = stamp(base)
        for (const field of fields)
          if (state.base?.[field] !== current[field] && !state.confirmed.includes(field))
            state.confirmed.push(field)
        state.draft.revision = base.revision
        state.base = current
      }
      delete state.model
      delete state.focus
      state.rejected = []
      delete state.skipped
      delete state.mcpAccepted
      const next = goal(input, state.kind)
      if (base) next.forbidden = plain(retainedLimits(state.forbidden, next.forbidden, next.goal), 1024)
      return this.append(a, creationId, row.revision, { ...state, ...next }, 'editing')
    }
    if (!base && !skill && state.kind !== 'mcp') throw Failure.unavailable()
    if (outdated(session)) throw conflict()
    if (op === 'creation.generate') {
      if (choice(input, 'step', 'prepare', 'send') === 'prepare') return this.prepare(a, session, input)
      write(input, 'creationId', 'step', 'batch')
      if (row.billing !== 'held' || row.batch !== positive(input, 'batch') || this.expired(session))
        throw conflict()
      this.authorize(a, state)
      return this.append(a, creationId, row.revision, state, 'generating', row.batch, row.origin_key)
    }
    if (op !== 'creation.accept') throw Failure.invisible()
    if (state.kind === 'mcp') {
      write(input, 'creationId', 'batch', 'mcpDecision')
      if (row.batch !== positive(input, 'batch')) throw conflict()
      const advice = mcpSuggestion(this.answer(a, session), state)
      state.mcpAccepted = choice(input, 'mcpDecision', 'apply', 'reject') === 'apply'
      if (state.mcpAccepted && 'requirement' in advice) throw Failure.invalid()
      return this.append(a, creationId, row.revision, state, 'completed', row.batch, row.origin_key)
    }
    if (skill) {
      write(input, 'creationId', 'batch', 'draftRevision', 'draftDigest', 'accepted', 'rejected')
      if (row.batch !== positive(input, 'batch')) throw conflict()
      checkSkillVersion(input, skill)
      const values = fileSuggestions(this.answer(a, session), state, skill)
      const pick = chooseFiles(input, values, skill)
      if (pick.accepted.length) rememberSkill(state, this.content.saveCreation(a, pick.save), pick.accepted)
      state.skipped = [...(state.skipped ?? []), ...pick.rejected]
      return this.append(
        a,
        creationId,
        row.revision,
        state,
        pick.done ? 'completed' : 'generating',
        row.batch,
        row.origin_key,
      )
    }
    if (!base || !state.draft) throw Failure.unavailable()
    write(input, 'creationId', 'batch', 'draftRevision', 'accepted', 'rejected')
    if (row.batch !== positive(input, 'batch') || base.revision !== amount(input, 'draftRevision'))
      throw conflict()
    const { values, support } = suggestions(this.answer(a, session), state, base)
    const { accepted, rejected } = decision(input, values)
    if (accepted.length) {
      if (accepted.includes('title')) base.title = found(values.title)
      if (accepted.includes('prompt')) base.config.prompt = found(values.prompt)
      updateBrief(
        base,
        state,
        support,
        { creationId, batch: row.batch },
        accepted.includes('instructions') ? values.instructions : undefined,
      )
      if (!base.title) throw new Failure(409, 'INCOMPLETE_DRAFT')
      state.draft.revision = this.agents.saveCreation(a, {
        requestId: input.requestId,
        agentId: state.draft.agentId,
        draftId: state.draft.draftId,
        expectedRevision: base.revision,
        title: base.title,
        config: base.config,
      })
      state.base = stamp(base)
      state.confirmed.push(...accepted.filter((field) => !state.confirmed.includes(field)))
    }
    state.rejected.push(...rejected)
    const done = accepted.length + rejected.length === Object.keys(values).length
    return this.append(
      a,
      creationId,
      row.revision,
      state,
      done ? 'completed' : 'generating',
      row.batch,
      row.origin_key,
    )
  }
  private binding(a: Actor, state: State, modelId: string, modelVersion: number): ModelBinding {
    return {
      source: space(a),
      agent: state.draft?.agentId ?? '',
      id: modelId,
      version: modelVersion,
    }
  }
  private authorize(a: Actor, state: State) {
    this.access.require(a, 'creation.generate')
    this.access.require(a, 'models.use')
    const model = found(state.model)
    const binding = this.binding(a, state, model.modelId, model.modelVersion)
    const grant = this.models.authorize(a, binding, 'creation')
    if (grant.revision !== model.grant) throw Failure.forbidden()
    return binding
  }
  private prepare(a: Actor, session: Session, input: Json) {
    const { row, state, creationId } = session
    write(input, 'creationId', 'step', 'modelId', 'modelVersion', ...(state.draft ? ['focus'] : []))
    if ('focus' in input) {
      state.focus = choice(input, 'focus', 'instructions')
    } else delete state.focus
    this.access.require(a, 'models.use')
    const modelId = id(input, 'modelId'),
      modelVersion = positive(input, 'modelVersion')
    const binding = this.binding(a, state, modelId, modelVersion)
    const grant = this.models.authorize(a, binding, 'creation')
    const model = found(this.#creationStore.creationModel({ tenantId: a.tenant, modelId, modelVersion }))
    // A new creation number cannot bypass a pending delivery of the same draft.
    const pending = this.#creationStore.creationPending({
      tenantId: a.tenant,
      spaceId: space(a),
      actor: a.actor,
      agentId: binding.agent || null,
      draftId: found(draftId(state)),
    })
    if (pending) {
      if (pending.state === 'sent') throw new Failure(409, 'DELIVERY_UNKNOWN')
      if (Date.now() < found(pending.send_deadline)) throw conflict()
      this.budget.releaseUnsent(a, pending.origin_key)
    }
    if (this.models.remainingInput(a, binding, prompt(state)) < 0) throw new Failure(422, 'CONTEXT_LIMIT')
    const batch = row.revision + 1
    const origin = hash('creation', a.tenant, space(a), a.actor, creationId, String(batch))
    this.budget.reserveModel(a, origin, 'creation', model.context_limit, grant.target.unitE8, {
      agent: binding.agent || undefined,
      model: binding.id,
    })
    state.model = {
      modelId,
      modelVersion,
      grant: grant.revision,
      processor: model.target_ref,
      expiresMs: Date.now() + 900_000,
    }
    state.rejected = []
    delete state.skipped
    delete state.mcpAccepted
    return this.append(a, creationId, row.revision, state, 'reserved', batch, origin)
  }
  private expired({ row, state }: Session) {
    return Date.now() >= (row.billing === 'held' ? found(row.send_deadline) : found(state.model).expiresMs)
  }
  private async send(a: Actor, receipt: CreationReceipt) {
    // A replay may resume a confirmed command interrupted before the model transaction.
    // Once that transaction has marked the call sent, only its original receipt is read.
    const check = () => {
      const session = this.load(a, receipt.creationId)
      const { row, state } = session
      if (
        row.revision !== receipt.revision ||
        row.origin_key !== receipt.origin ||
        row.phase !== 'generating' ||
        outdated(session) ||
        this.expired(session)
      )
        throw conflict()
      return { binding: this.authorize(a, state), input: prompt(state) }
    }
    const pending = this.db.transaction(() => {
      const { row } = this.load(a, receipt.creationId)
      return row.revision === receipt.revision && row.billing === 'held' ? check() : null
    })
    if (!pending) return
    try {
      await this.models.generate(a, found(receipt.origin), 'creation', pending.binding, pending.input, check)
    } catch (error) {
      if (!(error instanceof Failure) || !['DELIVERY_UNKNOWN', 'UPSTREAM_INVALID'].includes(error.code))
        throw error
    }
  }
  private answer(a: Actor, session: Session, preview = false) {
    const { row, state } = session
    if (
      (row.phase !== 'generating' && !(preview && row.phase === 'completed')) ||
      row.delivery !== 'done' ||
      row.billing !== 'settled' ||
      this.expired(session)
    )
      throw conflict()
    this.authorize(a, state)
    const output = this.access.content(a, 'generation', found(row.response_id))
    return string(output, 'answer')
  }
  private progress(a: Actor, session: Session) {
    const { row, state, base, creationId } = session
    const { kind, goal, forbidden, draft, confirmed } = state
    const result: Json = {
      creationId,
      revision: row.revision,
      kind,
      goal,
      forbidden,
      confirmed,
      ...(draft && { draft }),
      ...(state.focus && { focus: state.focus }),
      ...(state.skillDraft && { skillDraft: state.skillDraft, preserved: state.preserved }),
    }
    if (row.origin_key) {
      const { modelId, modelVersion, processor, expiresMs } = found(state.model)
      result.origin = row.origin_key
      result.batch = row.batch
      result.call = {
        modelId,
        modelVersion,
        processor,
        payer: a.actor,
        space: space(a),
        fields: ['goal', 'forbidden'],
        billing: row.billing,
        maxE8: row.max_e8,
        expiresMs: row.billing === 'held' ? row.send_deadline : expiresMs,
        ...(row.billing === 'settled' && { amountE8: found(row.amount_e8) }),
      }
    }
    if (row.phase === 'cancelled') return { ...result, state: 'cancelled' }
    if (row.billing === 'sent')
      return { ...result, state: row.delivery === 'sent' ? 'generating' : 'unknown' }
    if (outdated(session)) return { ...result, state: 'changed' }
    if (
      row.phase === 'editing' ||
      (row.phase === 'completed' && ((!base && !state.mcpAccepted) || this.expired(session)))
    )
      return { ...result, state: row.phase }
    if (this.expired(session)) return { ...result, state: 'expired' }
    if (row.billing === 'held') return { ...result, state: 'reserved' }
    try {
      const answer = this.answer(a, session, true)
      if (kind === 'mcp')
        return {
          ...result,
          state: state.mcpAccepted ? 'completed' : 'ready',
          mcpSuggestion: mcpSuggestion(answer, state),
        }
      if (session.skill) {
        const files = fileSuggestions(answer, state, session.skill)
        return files.length
          ? { ...result, state: 'ready', fileSuggestions: files }
          : { ...result, state: 'completed' }
      }
      const { values, support } = suggestions(answer, state, found(base))
      if (Object.keys(support).length) result.support = support
      if (row.phase === 'completed') return { ...result, state: 'completed' }
      return Object.keys(values).length
        ? {
            ...result,
            state: 'ready',
            suggestions: values,
            confirmed: confirmed.filter((field) => !(field in values)),
          }
        : { ...result, state: 'completed' }
    } catch (error) {
      if (!(error instanceof Failure)) throw error
      return { ...result, state: 'failed' }
    }
  }

  latestPlan(key: PlanScope) {
    return this.#creationStore.matchingLatest(key)
  }
  adoptions(key: PlanScope, planId: string) {
    const { tenantId, spaceId, actor: author, creationId } = key
    return this.#creationStore.creationAdoptions({ tenantId, spaceId, author, creationId, planId })
  }
  confirmed(key: PlanScope, requirementId: string, kind: string) {
    return this.#creationStore.creationConfirmed({ ...key, requirementId, kind })
  }
  recordPlan(
    key: PlanScope,
    requirementRevision: number,
    planId: string,
    base: { revision: number; draftRevision: number },
    contentId: string,
  ) {
    changed(
      this.#creationStore.matchingRecord({
        ...key,
        requirementRevision,
        planId,
        creationRevision: base.revision,
        draftRevision: base.draftRevision,
        contentId,
        createdMs: Date.now(),
      }),
    )
  }
}
