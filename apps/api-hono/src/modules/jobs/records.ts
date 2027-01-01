import { bindingKey, builtin, isToolSet } from '@mira/contracts/tool-binding'
import type { Access } from '../access/public.ts'
import { Collaboration, type Collaborators } from '../collaboration/public.ts'
import type { Views } from '../core/public.ts'
import {
  Database,
  Failure,
  choice,
  conflict,
  digest,
  found,
  id,
  ids,
  only,
  positive,
  shape,
  space,
  string,
  type Actor,
  type Json,
} from '../core/public.ts'
import type { Enterprise } from '../enterprise/public.ts'
import type { Knowledge } from '../knowledge/public.ts'
import type { ModelService } from '../model/public.ts'
import { fields, type AgentContent, type Deployments, type Selection } from '../release/public.ts'
import type { RuntimeControl } from '../runtime/public.ts'
import { JobEvents, summary, terminal } from './events.ts'
import { JobFiles } from './files.ts'
import { PurchaseSteps } from './purchase.ts'
import { JobsStore } from './store.generated.ts'

export function collaborative(selected: Selection) {
  return Array.isArray(selected.config.collaborators) && selected.config.collaborators.length > 0
}
export function owner(a: Actor, row: Views['ChatGetView'] | Views['JobGetView']) {
  if (a.actor !== row.actor || a.space !== row.space_id) throw Failure.invisible()
}

export class JobRecords {
  readonly #jobsStore: JobsStore
  protected readonly db: Database
  protected readonly access: Access
  protected readonly deployments: Deployments
  protected readonly assets: AgentContent
  private readonly collaborators: Collaborators
  protected readonly runtime: RuntimeControl
  protected readonly models: ModelService
  protected readonly knowledge: Knowledge | null
  protected readonly enterprise: Enterprise | null
  protected readonly events: JobEvents
  protected readonly purchases: PurchaseSteps
  protected readonly files: JobFiles
  private readonly reviews: Collaboration | null
  constructor(
    db: Database,
    access: Access,
    deployments: Deployments,
    assets: AgentContent,
    collaborators: Collaborators,
    runtime: RuntimeControl,
    models: ModelService,
    knowledge: Knowledge | null,
  ) {
    this.#jobsStore = new JobsStore(db)
    this.db = db
    this.access = access
    this.deployments = deployments
    this.assets = assets
    this.collaborators = collaborators
    this.runtime = runtime
    this.models = models
    this.knowledge = knowledge
    knowledge?.chatScope((a, basisId, revision) => {
      access.require(a, 'jobs.submit')
      access.require(a, 'models.use')
      const selected = deployments.current(a, basisId, 'chat', false)
      if (!fields(selected.basis).has('knowledge') || !('knowledgeRevision' in selected.config))
        throw Failure.forbidden()
      if (positive(selected.config, 'knowledgeRevision') !== revision)
        throw new Failure(409, 'RECONFIRM_REQUIRED')
    })
    this.enterprise = assets.enterprise
    this.files = new JobFiles(db, access)
    this.events = new JobEvents(db, access)
    this.purchases = new PurchaseSteps(db, this.events)
    this.reviews = db.enabled('collaboration')
      ? new Collaboration(
          db,
          access,
          collaborators,
          assets,
          {
            requireState: (a, job) => this.requireJob(a, job).state,
            originalDigest: (tenantId, jobId) => this.#jobsStore.jobInputs({ tenantId, jobId })[0].digest,
          },
          models,
          runtime,
        )
      : null
  }

  collaboration() {
    if (!this.reviews) throw Failure.forbidden()
    return this.reviews
  }

  protected read(a: Actor, op: string, input: Json) {
    const { events } = this
    this.access.require(a, op === 'jobs.answer' ? 'jobs.read' : op)
    if (op === 'jobs.list') {
      this.access.require(a, 'jobs.read')
      const home = 'view' in input
      only(input, home ? 'view' : 'sessionId')
      if (home) choice(input, 'view', 'home')
      const sessionId = 'sessionId' in input ? id(input, 'sessionId') : null
      const items = this.recent(a, home, sessionId).map(summary)
      this.markCancellable(a, items)
      return { items }
    }
    if (op === 'jobs.download') {
      only(input, 'jobId', 'fileId')
      const file = id(input, 'fileId'),
        uses = this.#jobsStore.jobFileUses({ tenantId: a.tenant, fileId: file })
      if ('jobId' in input) {
        const job = id(input, 'jobId')
        this.requireJob(a, job)
        if (!uses.some((use) => use.job_id === job)) throw Failure.invisible()
      } else for (const use of uses) this.requireJob(a, use.job_id)
      return this.files.file(a, file, 'download')
    }
    const job = id(input, 'jobId')
    if (op === 'jobs.events') return events.page(a, this.requireJob(a, job), input)
    shape(input, 'jobId')
    if (op === 'jobs.answer') return this.answer(a, job)
    if (op === 'jobs.export') {
      const last = this.requireJob(a, job)
      if (last.channel !== 'chat') throw Failure.invisible()
      const sessionId = last.session_id,
        items: Json[] = []
      let size = 0
      for (const entry of this.#jobsStore.jobHistory({
        tenantId: a.tenant,
        sessionId,
        actor: a.actor,
        spaceId: a.space,
        round: last.round,
      })) {
        const jobId = entry.job_id,
          row = this.requireJob(a, jobId),
          state = row.state
        if (!terminal.has(state)) throw conflict()
        const turn = {
          jobId,
          round: row.round,
          version: row.version,
          state,
          text: string(this.input(a, jobId), 'text'),
          ...(state === 'succeeded' ? { answer: string(events.answer(a, row), 'text') } : {}),
        }
        size += Buffer.byteLength(JSON.stringify(turn))
        if (size > 8 * 1024 * 1024) throw new Failure(413, 'EXPORT_LIMIT')
        items.push(turn)
      }
      if (items.length !== last.round) throw conflict()
      return { sessionId, items }
    }
    if (op !== 'jobs.read') throw Failure.invisible()
    const row = this.requireJob(a, job),
      result = summary(row)
    if (row.tool) {
      const items = this.selection(a, row).config.tools
      if (!isToolSet(items)) throw Failure.invisible()
      const binding = items.find((t) => bindingKey(t) === row.tool)
      if (!binding) throw Failure.invisible()
      if (!builtin(binding)) result.registration = binding
    }
    this.markCancellable(a, [result])
    result.channel = row.channel
    const original = this.input(a, job)
    result.text = string(original, 'text')
    const citations = 'citationIds' in original ? ids(original, 'citationIds', 12) : []
    if (citations.length)
      result.citations = citations.map((citationId) => {
        if (!this.knowledge) throw Failure.invisible()
        return { citationId, title: string(this.knowledge.citation(a, citationId), 'title') }
      })
    const uses = this.#jobsStore.jobFiles({ tenantId: a.tenant, jobId: job })
    if (uses.length) result.files = uses.map((file) => this.files.file(a, file.file_id, 'info'))
    if (row.state === 'failed')
      result.retryable =
        found(this.#jobsStore.jobExecution({ tenantId: a.tenant, jobId: job, attemptId: row.attempt_id }))
          .retryable === 1
    if (row.state === 'succeeded') result.answer = events.answer(a, row)
    if (this.reviewPending(row)) result.reviewPending = true
    this.purchases.project(row, result)
    return result
  }
  private markCancellable(a: Actor, items: Json[]) {
    if (!this.enterprise) return
    const ready = items.filter((item) => item.state === 'ready')
    const calls = this.enterprise.cancellableReads(
      a,
      ready.map((item) => id(item, 'jobId')),
    )
    for (const item of ready) if (calls.has(id(item, 'jobId'))) item.cancelReadyRead = true
  }
  protected reviewStep(row: Views['JobGetView']) {
    return this.#jobsStore.jobStepInfo({ tenantId: row.tenant_id, jobId: row.job_id, stepId: 'review' })
  }
  protected reviewPending(row: Views['JobGetView']) {
    return (
      !!this.reviewStep(row) &&
      (row.state === 'receipt' || this.collaboration().pending(row.tenant_id, row.job_id))
    )
  }
  protected preflight(row: Views['JobGetView']) {
    const step = this.reviewStep(row)
    return step?.state === 'open' ? step.kind : null
  }

  file(a: Actor, fileId: string) {
    return this.files.file(a, fileId, 'info')
  }
  answer(a: Actor, job: string) {
    return this.events.answer(a, this.requireJob(a, job))
  }
  material(a: Actor, job: string) {
    this.requireJob(a, job)
    const files = this.#jobsStore
      .jobFiles({ tenantId: a.tenant, jobId: job })
      .map((file) => this.files.file(a, file.file_id, 'material'))
    return { text: string(this.input(a, job), 'text'), files }
  }
  staffResult(requester: Actor, assignee: Actor, job: string) {
    if (requester.tenant !== assignee.tenant || space(requester) !== assignee.space) throw Failure.invisible()
    this.access.member(requester, space(requester))
    const row = this.requireJob(assignee, job)
    if (row.channel !== 'staff') throw Failure.invisible()
    const answer = this.#jobsStore.jobAnswer({
      tenantId: assignee.tenant,
      jobId: job,
      attemptId: row.attempt_id,
    })
    return {
      jobId: job,
      state: row.state,
      revision: row.revision,
      updatedMs: row.updated_ms,
      ...(answer ? { answerDigest: answer.digest } : {}),
    }
  }

  protected epoch(a: Actor) {
    return a.space == null ? 0 : this.access.member(a, a.space)
  }
  protected binding(a: Actor, session: Views['ChatGetView'], receiptOnly = false) {
    owner(a, session)
    if (session.identity_epoch !== a.identityEpoch || session.membership_epoch !== this.epoch(a))
      throw Failure.invisible()
    const key = session.basis_id,
      purpose = session.purpose
    const selected = receiptOnly
      ? this.deployments.receipt(a, key, purpose)
      : this.deployments.current(a, key, purpose, true)
    const basis = selected.basis,
      allowed = fields(basis)
    if (
      session.version !== selected.version ||
      session.agent_id !== selected.agent ||
      session.grant_rev !== basis.grant_rev ||
      session.payer !== basis.payer ||
      !session.fields.split(',').every((value) => value === 'deliver' || allowed.has(value))
    )
      throw Failure.forbidden()
    this.checkCollaboration(a, selected, true)
    return selected
  }
  protected checkCollaboration(a: Actor, selected: Selection, continuing: boolean) {
    if (!collaborative(selected)) return
    if (!fields(selected.basis).has('delegate')) throw Failure.forbidden()
    this.collaborators.validate(a, selected.agent, selected.config, selected.version, continuing)
  }
  protected selection(a: Actor, job: Views['JobGetView']) {
    return this.binding(a, found(this.#jobsStore.chatGet({ tenantId: a.tenant, sessionId: job.session_id })))
  }
  // Only re-use a current release. Never include the job's input, files or answer.
  quality(a: Actor, jobId: string) {
    const row = this.requireJob(a, jobId)
    const selected = this.deployments.current(a, row.basis_id, 'chat', false)
    const { release, config, executor, model, agent, version } = selected
    if (
      row.state !== 'succeeded' ||
      row.channel !== 'chat' ||
      a.actor !== executor.actor ||
      a.space !== executor.space ||
      row.agent_id !== agent ||
      row.version !== version ||
      config.execution !== 'answer' ||
      config.delivery !== 'whole' ||
      Object.hasOwn(config, 'soul') ||
      Object.hasOwn(config, 'knowledgeRevision') ||
      [config.skills, config.tools, config.collaborators].some(
        (items) => items != null && (!Array.isArray(items) || items.length !== 0),
      )
    )
      throw Failure.forbidden()
    return {
      agentId: agent,
      version,
      prompt: string(config, 'prompt'),
      model,
      environmentId: release.environment_id,
      environmentRevision: release.environment_rev,
      digest: release.digest,
      attemptId: row.attempt_id,
    }
  }
  requireJob(a: Actor, job: string, receiptOnly = false) {
    this.access.require(a, 'jobs.read')
    const row = found(this.#jobsStore.jobGet({ tenantId: a.tenant, jobId: job }))
    this.requireReader(a, row)
    return this.visible(a, row, receiptOnly)
  }
  private requireReader(a: Actor, row: Views['JobGetView']) {
    owner(a, row)
    if (['staff', 'a2a'].includes(row.channel) && a.sessionId !== this.sender(row).sessionId)
      throw Failure.invisible()
    if (row.tool != null && row.state === 'succeeded') this.access.require(a, 'enterprise.receipt')
  }
  private recent(a: Actor, home: boolean, sessionId: string | null) {
    const candidates: Views['JobGetView'][] = []
    const completed: Views['JobGetView'][] = []
    for (const row of this.#jobsStore.jobRecent({ tenantId: a.tenant, actor: a.actor, spaceId: a.space })) {
      // A missing receipt permission rejects the whole window, even for a narrower view.
      try {
        this.requireReader(a, row)
      } catch (error) {
        if (!(error instanceof Failure) || error.status !== 404) throw error
        continue
      }
      if (sessionId !== null && sessionId !== row.session_id) continue
      if (home && terminal.has(row.state)) completed.push(row)
      else candidates.push(row)
    }
    const items = this.visibleBatch(a, candidates, home ? 6 : 100)
    return home && !items.length ? this.visibleBatch(a, completed, 6) : items
  }
  private visibleBatch(a: Actor, rows: Views['JobGetView'][], limit: number) {
    const items: Views['JobGetView'][] = []
    for (let start = 0; start < rows.length; start += limit) {
      const batch = rows.slice(start, start + limit)
      const bindings = this.#jobsStore.chatForJobs({
        tenantId: a.tenant,
        actor: a.actor,
        spaceId: a.space,
        sessionIds: JSON.stringify([...new Set(batch.map((row) => row.session_id))]),
      })
      const sessions = new Map(bindings.map((session) => [session.session_id, session]))
      for (const row of batch) {
        try {
          items.push(this.visible(a, row, false, sessions))
          if (items.length === limit) return items
        } catch (error) {
          if (!(error instanceof Failure) || error.status !== 404) throw error
        }
      }
    }
    return items
  }
  private visible(
    a: Actor,
    row: Views['JobGetView'],
    receiptOnly: boolean,
    sessions?: ReadonlyMap<string, Views['ChatGetView']>,
  ) {
    const job = row.job_id
    try {
      const session = found(
        sessions
          ? sessions.get(row.session_id)
          : this.#jobsStore.chatGet({ tenantId: a.tenant, sessionId: row.session_id }),
      )
      const selected = this.binding(a, session, receiptOnly)
      const tools = selected.config.tools
      if (
        row.tool != null &&
        (!fields(selected.basis).has('tools') ||
          !isToolSet(tools) ||
          !tools.some((tool) => bindingKey(tool) === row.tool))
      )
        throw Failure.invisible()
      if ('knowledgeRevision' in selected.config) {
        if (!this.knowledge) throw Failure.invisible()
        const subjects = found(
          this.#jobsStore.jobSubjects({
            tenantId: a.tenant,
            sessionId: row.session_id,
            round: row.round,
            jobId: job,
          }),
        )
        for (const source of this.knowledge.chatSources({ tenantId: a.tenant, jobIds: subjects.ids }))
          this.knowledge.citation(a, source.citation_id)
      }
    } catch (error) {
      if (!(error instanceof Failure) || error.status >= 500) throw error
      throw Failure.invisible()
    }
    return row
  }
  protected input(a: Actor, job: string) {
    const parts = this.#jobsStore.jobInputs({ tenantId: a.tenant, jobId: job }).map((item) => {
      const data = this.access.content(a, 'job-input', item.content_id)
      if (digest(data) !== item.digest) throw Failure.unavailable()
      return data
    })
    if (!parts.length) throw Failure.unavailable()
    return { ...parts[0], text: parts.map((part) => string(part, 'text')).join('\n') } as Json
  }
  protected sender(row: Views['JobGetView']): Actor {
    const context = {
      tenant: row.tenant_id,
      actor: row.actor,
      space: row.space_id == null ? null : row.space_id,
      sessionId: '',
      identityEpoch: 0,
      node: false,
    }
    const authority = this.access.content(context, 'job-authority', row.authority_id)
    return {
      ...context,
      sessionId: string(authority, 'sessionId'),
      identityEpoch: positive(authority, 'epoch'),
    }
  }
}
