import type { Db03Access } from '../access/public.ts'
import {
  Database,
  Failure,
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
  type Db03Actor,
  type Json,
  type Row,
} from '../core/public.ts'
import { fields, type Db03Deployments, type Db03Agents, type Selection } from '../release/public.ts'
import type { Db03Knowledge } from '../knowledge/public.ts'
import type { Db03Enterprise } from '../enterprise/public.ts'
import type { Db03Model } from '../model/public.ts'
import type { Db03Runtime } from '../runtime/public.ts'
import { JobEvents, summary, terminal } from './events.ts'
import { PurchaseSteps } from './purchase.ts'
import { JobFiles } from './files.ts'

export function collaborative(selected: Selection) {
  return Array.isArray(selected.config.collaborators) && selected.config.collaborators.length > 0
}
export function owner(a: Db03Actor, row: Row) {
  if (a.actor !== row.text('actor') || a.space !== row.fields.space_id) throw Failure.invisible()
}

export class JobRecords {
  protected readonly db: Database
  protected readonly access: Db03Access
  protected readonly deployments: Db03Deployments
  protected readonly agents: Db03Agents
  protected readonly runtime: Db03Runtime
  protected readonly models: Db03Model
  protected readonly knowledge: Db03Knowledge | null
  protected readonly enterprise: Db03Enterprise | null
  protected readonly events: JobEvents
  protected readonly purchases: PurchaseSteps
  protected readonly files: JobFiles
  constructor(
    db: Database,
    access: Db03Access,
    deployments: Db03Deployments,
    agents: Db03Agents,
    runtime: Db03Runtime,
    models: Db03Model,
    knowledge: Db03Knowledge | null,
    enterprise: Db03Enterprise | null,
  ) {
    this.db = db
    this.access = access
    this.deployments = deployments
    this.agents = agents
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
    this.enterprise = enterprise
    this.files = new JobFiles(db, access)
    this.events = new JobEvents(db, access)
    this.purchases = new PurchaseSteps(db, this.events)
  }

  protected read(a: Db03Actor, op: string, input: Json) {
    const { db, events } = this
    this.access.require(a, op === 'jobs.answer' ? 'jobs.read' : op)
    if (op === 'jobs.list') {
      shape(input)
      const items: Json[] = []
      for (const row of db.all('job.recent', a.tenant, a.actor, a.space)) {
        try {
          this.requireJob(a, row.text('job_id'))
          items.push(summary(row))
        } catch (error) {
          if (!(error instanceof Failure) || error.status !== 404) throw error
        }
      }
      return { items }
    }
    if (op === 'jobs.download') {
      only(input, 'jobId', 'fileId')
      const file = id(input, 'fileId'),
        uses = db.all('job.fileUses', a.tenant, file)
      if ('jobId' in input) {
        const job = id(input, 'jobId')
        this.requireJob(a, job)
        if (!uses.some((use) => use.text('job_id') === job)) throw Failure.invisible()
      } else for (const use of uses) this.requireJob(a, use.text('job_id'))
      return this.files.file(a, file, 'download')
    }
    const job = id(input, 'jobId')
    if (op === 'jobs.events') return events.page(a, this.requireJob(a, job), input)
    shape(input, 'jobId')
    if (op === 'jobs.answer') return this.answer(a, job)
    if (op === 'jobs.export') {
      const last = this.requireJob(a, job)
      if (last.text('channel') !== 'chat') throw Failure.invisible()
      const sessionId = last.text('session_id'),
        items: Json[] = []
      let size = 0
      for (const entry of db.all(
        'job.history',
        a.tenant,
        sessionId,
        a.actor,
        a.space,
        last.number('round'),
      )) {
        const jobId = entry.text('job_id'),
          row = this.requireJob(a, jobId),
          state = row.text('state')
        if (!terminal.has(state)) throw conflict()
        const turn = {
          jobId,
          round: row.number('round'),
          version: row.number('version'),
          state,
          text: string(this.input(a, jobId), 'text'),
          ...(state === 'succeeded' ? { answer: string(events.answer(a, row), 'text') } : {}),
        }
        size += Buffer.byteLength(JSON.stringify(turn))
        if (size > 8 * 1024 * 1024) throw new Failure(413, 'EXPORT_LIMIT')
        items.push(turn)
      }
      if (items.length !== last.number('round')) throw conflict()
      return { sessionId, items }
    }
    if (op !== 'jobs.read') throw Failure.invisible()
    const row = this.requireJob(a, job),
      result = summary(row)
    result.channel = row.text('channel')
    const original = this.input(a, job)
    result.text = string(original, 'text')
    const citations = 'citationIds' in original ? ids(original, 'citationIds', 12) : []
    if (citations.length)
      result.citations = citations.map((citationId) => {
        if (!this.knowledge) throw Failure.invisible()
        return { citationId, title: string(this.knowledge.citation(a, citationId), 'title') }
      })
    const uses = db.all('job.files', a.tenant, job)
    if (uses.length) result.files = uses.map((file) => this.files.file(a, file.text('file_id'), 'info'))
    if (row.text('state') === 'failed')
      result.retryable =
        found(db.one('job.execution', a.tenant, job, row.text('attempt_id'))).number('retryable') === 1
    if (row.text('state') === 'succeeded') result.answer = events.answer(a, row)
    if (this.reviewPending(row)) result.reviewPending = true
    this.purchases.project(row, result)
    return result
  }
  protected reviewStep(row: Row) {
    return this.db.one('job.stepInfo', row.text('tenant_id'), row.text('job_id'), 'review')
  }
  protected reviewPending(row: Row) {
    return (
      !!this.reviewStep(row) &&
      (row.text('state') === 'receipt' ||
        this.agents.collaboration().pending(row.text('tenant_id'), row.text('job_id')))
    )
  }
  protected preflight(row: Row) {
    const step = this.reviewStep(row)
    return step?.text('state') === 'open' ? step.text('kind') : null
  }

  file(a: Db03Actor, fileId: string) {
    return this.files.file(a, fileId, 'info')
  }
  answer(a: Db03Actor, job: string) {
    return this.events.answer(a, this.requireJob(a, job))
  }
  material(a: Db03Actor, job: string) {
    this.requireJob(a, job)
    const files = this.db
      .all('job.files', a.tenant, job)
      .map((file) => this.files.file(a, file.text('file_id'), 'material'))
    return { text: string(this.input(a, job), 'text'), files }
  }
  staffResult(requester: Db03Actor, assignee: Db03Actor, job: string) {
    if (requester.tenant !== assignee.tenant || space(requester) !== assignee.space) throw Failure.invisible()
    this.access.member(requester, space(requester))
    const row = this.requireJob(assignee, job)
    if (row.text('channel') !== 'staff') throw Failure.invisible()
    const answer = this.db.one('job.answer', assignee.tenant, job, row.text('attempt_id'))
    return {
      jobId: job,
      state: row.text('state'),
      revision: row.number('revision'),
      updatedMs: row.number('updated_ms'),
      ...(answer ? { answerDigest: answer.text('digest') } : {}),
    }
  }

  protected epoch(a: Db03Actor) {
    return a.space == null ? 0 : this.access.member(a, a.space)
  }
  protected binding(a: Db03Actor, session: Row, receiptOnly = false) {
    owner(a, session)
    if (
      session.number('identity_epoch') !== a.identityEpoch ||
      session.number('membership_epoch') !== this.epoch(a)
    )
      throw Failure.invisible()
    const key = session.text('basis_id'),
      purpose = session.text('purpose')
    const selected = receiptOnly
      ? this.deployments.receipt(a, key, purpose)
      : this.deployments.current(a, key, purpose, true)
    const basis = selected.basis,
      allowed = fields(basis)
    if (
      session.number('version') !== selected.version ||
      session.text('agent_id') !== selected.agent ||
      session.number('grant_rev') !== basis.number('grant_rev') ||
      session.text('payer') !== basis.text('payer') ||
      !session
        .text('fields')
        .split(',')
        .every((value) => value === 'deliver' || allowed.has(value))
    )
      throw Failure.forbidden()
    this.checkCollaboration(a, selected, true)
    return selected
  }
  protected checkCollaboration(a: Db03Actor, selected: Selection, continuing: boolean) {
    if (!collaborative(selected)) return
    if (!fields(selected.basis).has('delegate')) throw Failure.forbidden()
    this.agents.collaboration().validate(a, selected.agent, selected.config, selected.version, continuing)
  }
  protected selection(a: Db03Actor, job: Row) {
    return this.binding(a, found(this.db.one('chat.get', a.tenant, job.text('session_id'))))
  }
  // Only re-use a current release. Never include the job's input, files or answer.
  quality(a: Db03Actor, jobId: string) {
    const row = this.requireJob(a, jobId)
    const selected = this.deployments.current(a, row.text('basis_id'), 'chat', false)
    const { release, config, executor, model, agent, version } = selected
    if (
      row.text('state') !== 'succeeded' ||
      row.text('channel') !== 'chat' ||
      a.actor !== executor.actor ||
      a.space !== executor.space ||
      row.text('agent_id') !== agent ||
      row.number('version') !== version ||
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
      environmentId: release.text('environment_id'),
      environmentRevision: release.number('environment_rev'),
      digest: release.text('digest'),
      attemptId: row.text('attempt_id'),
    }
  }
  requireJob(a: Db03Actor, job: string, receiptOnly = false) {
    this.access.require(a, 'jobs.read')
    const row = found(this.db.one('job.get', a.tenant, job))
    owner(a, row)
    if (['staff', 'a2a'].includes(row.text('channel')) && a.sessionId !== this.sender(row).sessionId)
      throw Failure.invisible()
    if (row.fields.tool != null && row.text('state') === 'succeeded')
      this.access.require(a, 'enterprise.receipt')
    try {
      const session = found(this.db.one('chat.get', a.tenant, row.text('session_id')))
      const selected = this.binding(a, session, receiptOnly)
      if ('knowledgeRevision' in selected.config) {
        if (!this.knowledge) throw Failure.invisible()
        const subjects = found(
          this.db.one('job.subjects', a.tenant, row.text('session_id'), row.number('round'), job),
        )
        for (const source of this.db.all('kb.chatSources', a.tenant, subjects.text('ids')))
          this.knowledge.citation(a, source.text('citation_id'))
      }
    } catch (error) {
      if (!(error instanceof Failure) || error.status >= 500) throw error
      throw Failure.invisible()
    }
    return row
  }
  protected input(a: Db03Actor, job: string) {
    const parts = this.db.all('job.inputs', a.tenant, job).map((item) => {
      const data = this.access.content(a, 'job-input', item.text('content_id'))
      if (digest(data) !== item.text('digest')) throw Failure.unavailable()
      return data
    })
    if (!parts.length) throw Failure.unavailable()
    return { ...parts[0], text: parts.map((part) => string(part, 'text')).join('\n') } as Json
  }
  protected sender(row: Row): Db03Actor {
    const context = {
      tenant: row.text('tenant_id'),
      actor: row.text('actor'),
      space: row.fields.space_id == null ? null : row.text('space_id'),
      sessionId: '',
      identityEpoch: 0,
      node: false,
    }
    const authority = this.access.content(context, 'job-authority', row.text('authority_id'))
    return {
      ...context,
      sessionId: string(authority, 'sessionId'),
      identityEpoch: positive(authority, 'epoch'),
    }
  }
}
