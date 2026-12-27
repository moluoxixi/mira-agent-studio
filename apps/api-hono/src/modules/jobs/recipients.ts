import {
  Database,
  Failure,
  changed,
  conflict,
  digest,
  expected,
  found,
  id,
  only,
  shape,
  string,
  type Db03Actor,
  type Json,
  type Row,
} from '../core/public.ts'
import type { Db03Access } from '../access/public.ts'
import { type Db03Deployments, type Selection, fields } from '../release/public.ts'
import type { JobEvents } from './events.ts'

interface Owner {
  requireJob(a: Db03Actor, job: string): Row
}

// Delivery is a reference to the original final answer. The inbox contains no chat or execution handles.
export class JobRecipients {
  private readonly db: Database
  private readonly access: Db03Access
  private readonly deployments: Db03Deployments
  private readonly events: JobEvents
  private readonly jobs: Owner
  constructor(
    db: Database,
    access: Db03Access,
    deployments: Db03Deployments,
    events: JobEvents,
    jobs: Owner,
  ) {
    this.db = db
    this.access = access
    this.deployments = deployments
    this.events = events
    this.jobs = jobs
  }

  handle(a: Db03Actor, op: string, input: Json): Json {
    const { db, access, jobs } = this
    if (op === 'jobs.deliver') {
      // Null explicitly withdraws the current delivery. Omission must not withdraw it.
      if (Object.keys(input).length !== 4 || !Object.hasOwn(input, 'recipient')) throw Failure.invalid()
      const job = id(input, 'jobId'),
        recipient = input.recipient === null ? null : id(input, 'recipient')
      const revision = expected(input)
      return access.command(
        a,
        op,
        input,
        () => {
          const row = jobs.requireJob(a, job)
          const prior = db.one('job.recipient', a.tenant, job)
          if (revision !== (prior?.number('revision') ?? 0)) throw conflict()
          if (recipient === null && prior?.fields.recipient == null) throw conflict()
          this.append(a, row, recipient, prior)
          return { revision: revision + 1 }
        },
        op,
        () => jobs.requireJob(a, job),
      )
    }
    return db.transaction(() => {
      if (op === 'jobs.delivery') {
        access.require(a, 'jobs.deliver')
        shape(input, 'jobId')
        return this.status(a, jobs.requireJob(a, id(input, 'jobId')))
      }
      access.require(a, 'jobs.receive')
      if (op === 'jobs.inbox') return this.inbox(a, input)
      shape(input, 'deliveryId')
      const deliveryId = id(input, 'deliveryId')
      const item = found(db.one('job.received', a.tenant, a.actor, a.space, deliveryId))
      const row = this.available(a, item)
      if (!row) throw Failure.invisible()
      return { deliveryId, text: string(this.events.answer(a, row), 'text') }
    })
  }

  designate(a: Db03Actor, job: string, recipient: string) {
    this.access.require(a, 'jobs.deliver')
    this.access.require(a, 'jobs.read')
    this.append(a, found(this.db.one('job.get', a.tenant, job)), recipient, null)
  }
  private append(a: Db03Actor, row: Row, recipient: string | null, prior: Row | null) {
    let member: Row | null = null
    if (recipient !== null) {
      if (!this.shareable(a, row)) throw Failure.forbidden()
      member = this.recipient(a, row, recipient)
      if (!member) throw Failure.forbidden()
      if (prior?.fields.recipient === recipient && this.matches(member, prior)) throw conflict()
    }
    const revision = (prior?.number('revision') ?? 0) + 1
    changed(
      this.db.update(
        'job.deliver',
        a.tenant,
        row.text('job_id'),
        revision,
        Database.id(),
        recipient,
        member?.number('identity_epoch') ?? null,
        member?.number('membership_epoch') ?? null,
        Date.now(),
      ),
    )
  }
  private recipient(a: Db03Actor, row: Row, recipient: string) {
    const { db, access } = this
    const { tenant } = a
    if (
      !access.eligible(tenant, recipient, 'jobs.receive') ||
      access.person(tenant, recipient) === access.person(tenant, row.text('actor'))
    )
      return null
    return db.one('grant.member', tenant, row.text('space_id'), recipient)
  }
  private live(a: Db03Actor, row: Row, item: Row) {
    const member = this.recipient(a, row, item.text('recipient'))
    return !!member && this.matches(member, item)
  }
  private matches(member: Row, item: Row) {
    return (
      member.number('identity_epoch') === item.number('identity_epoch') &&
      member.number('membership_epoch') === item.number('membership_epoch')
    )
  }
  private status(a: Db03Actor, row: Row): Json {
    const prior = this.db.one('job.recipient', a.tenant, row.text('job_id'))
    const info = { revision: prior?.number('revision') ?? 0, allowed: this.shareable(a, row) }
    if (!prior) return { ...info, state: 'none' }
    if (prior.fields.recipient == null) return { ...info, state: 'revoked' }
    if (!info.allowed || !this.live(a, row, prior)) return { ...info, state: 'blocked' }
    return {
      ...info,
      recipient: prior.text('recipient'),
      state: row.text('state') === 'succeeded' ? 'available' : 'waiting',
    }
  }
  private available(a: Db03Actor, item: Row) {
    const row = this.db.one('job.get', a.tenant, item.text('job_id'))
    if (
      !row ||
      a.actor !== item.text('recipient') ||
      a.identityEpoch !== item.number('identity_epoch') ||
      !this.shareable(a, row) ||
      !this.live(a, row, item)
    )
      return null
    const saved = this.db.one('job.answer', a.tenant, row.text('job_id'), row.text('attempt_id'))
    return saved?.text('phase') === 'whole' ? row : null
  }
  private inbox(a: Db03Actor, input: Json): Json {
    only(input, 'after')
    let after = Object.hasOwn(input, 'after') ? id(input, 'after') : ''
    const items: Json[] = []
    for (;;) {
      const records = this.db.all('job.inbox', a.tenant, a.actor, a.space, after)
      for (const item of records) {
        after = item.text('delivery_id')
        const row = this.available(a, item)
        if (!row) continue
        if (items.length === 50) return { items, more: true }
        items.push({ deliveryId: after, completedMs: row.number('updated_ms') })
      }
      if (records.length < 100) return { items, more: false }
    }
  }
  private shareable(a: Db03Actor, job: Row) {
    const { db, access } = this
    const { tenant, space } = a,
      owner = job.text('actor')
    if (
      !space ||
      space !== job.fields.space_id ||
      job.text('channel') !== 'chat' ||
      job.number('round') !== 1 ||
      job.fields.tool != null ||
      !['queued', 'running', 'succeeded'].includes(job.text('state')) ||
      !access.eligible(tenant, owner, 'jobs.deliver') ||
      !access.eligible(tenant, owner, 'jobs.read')
    )
      return false
    const session = db.one('chat.get', tenant, job.text('session_id'))
    const sender = db.one('grant.member', tenant, space, owner)
    if (
      !sender ||
      !session ||
      owner !== session.text('actor') ||
      session.number('identity_epoch') !== sender.number('identity_epoch') ||
      session.number('membership_epoch') !== sender.number('membership_epoch') ||
      session.text('basis_id') !== job.text('basis_id')
    )
      return false
    let selected: Selection
    try {
      selected = this.deployments.current(a, session.text('basis_id'), 'chat', true)
    } catch (error) {
      if (!(error instanceof Failure) || error.status >= 500) throw error
      return false
    }
    const { basis } = selected
    const original = session.text('fields').split(',')
    const allowed = basis.text('allowed_fields').split(',')
    if (
      !selected.deliverable ||
      basis.text('agent_id') !== job.text('agent_id') ||
      basis.number('version') !== job.number('version') ||
      basis.text('payer') !== session.text('payer') ||
      basis.number('grant_rev') !== session.number('grant_rev') ||
      basis.fields.accepted_fields == null ||
      !original.includes('text') ||
      !original.includes('deliver') ||
      !original.every((value) => allowed.includes(value) && fields(basis).has(value))
    )
      return false
    const empty = (value: unknown) => value === undefined || (Array.isArray(value) && value.length === 0)
    const jobId = job.text('job_id')
    if (db.all('job.files', tenant, jobId).length) return false
    const sources = db.all('job.inputs', tenant, jobId)
    if (sources.length !== 1) return false
    // Only the sender opens the immutable input when designating a recipient.
    if (owner !== a.actor) return true
    const input = access.content(a, 'job-input', sources[0].text('content_id'))
    return (
      !input.needsInput &&
      empty(input.citationIds) &&
      empty(input.fileIds) &&
      !('tool' in input) &&
      !('sessionId' in input) &&
      digest(input) === sources[0].text('digest')
    )
  }
}
