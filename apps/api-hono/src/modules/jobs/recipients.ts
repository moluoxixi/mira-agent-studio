import type { Views } from '../core/public.ts'
import {
  requiredColumn,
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
} from '../core/public.ts'
import type { Db03Access } from '../access/public.ts'
import { type Db03Deployments, type Selection, fields } from '../release/public.ts'
import type { JobEvents } from './events.ts'

interface Owner {
  requireJob(a: Db03Actor, job: string): Views['JobGetView']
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
          const prior = db.jobs.jobRecipient({ tenantId: a.tenant, jobId: job })
          if (revision !== (prior?.revision ?? 0)) throw conflict()
          if (recipient === null && prior?.recipient == null) throw conflict()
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
      const item = found(
        db.jobs.jobReceived({ tenantId: a.tenant, recipient: a.actor, spaceId: a.space, deliveryId }),
      )
      const row = this.available(a, item)
      if (!row) throw Failure.invisible()
      return { deliveryId, text: string(this.events.answer(a, row), 'text') }
    })
  }

  designate(a: Db03Actor, job: string, recipient: string) {
    this.access.require(a, 'jobs.deliver')
    this.access.require(a, 'jobs.read')
    this.append(a, found(this.db.jobs.jobGet({ tenantId: a.tenant, jobId: job })), recipient, null)
  }
  private append(
    a: Db03Actor,
    row: Views['JobGetView'],
    recipient: string | null,
    prior: Views['JobRecipientView'] | null,
  ) {
    let member: Views['GrantMemberView'] | null = null
    if (recipient !== null) {
      if (!this.shareable(a, row)) throw Failure.forbidden()
      member = this.recipient(a, row, recipient)
      if (!member) throw Failure.forbidden()
      if (prior?.recipient === recipient && this.matches(member, prior)) throw conflict()
    }
    const revision = (prior?.revision ?? 0) + 1
    changed(
      this.db.jobs.jobDeliver({
        tenantId: a.tenant,
        jobId: row.job_id,
        revision,
        deliveryId: Database.id(),
        recipient,
        identityEpoch: member?.identity_epoch ?? null,
        membershipEpoch: member?.membership_epoch ?? null,
        createdMs: Date.now(),
      }),
    )
  }
  private recipient(a: Db03Actor, row: Views['JobGetView'], recipient: string) {
    const { db, access } = this
    const { tenant } = a
    if (
      !access.eligible(tenant, recipient, 'jobs.receive') ||
      access.person(tenant, recipient) === access.person(tenant, row.actor)
    )
      return null
    return db.release.grantMember({
      tenantId: tenant,
      spaceId: requiredColumn(row.space_id),
      memberId: recipient,
    })
  }
  private live(a: Db03Actor, row: Views['JobGetView'], item: Views['JobRecipientView']) {
    const member = this.recipient(a, row, requiredColumn(item.recipient))
    return !!member && this.matches(member, item)
  }
  private matches(member: Views['GrantMemberView'], item: Views['JobRecipientView']) {
    return member.identity_epoch === item.identity_epoch && member.membership_epoch === item.membership_epoch
  }
  private status(a: Db03Actor, row: Views['JobGetView']): Json {
    const prior = this.db.jobs.jobRecipient({ tenantId: a.tenant, jobId: row.job_id })
    const info = { revision: prior?.revision ?? 0, allowed: this.shareable(a, row) }
    if (!prior) return { ...info, state: 'none' }
    if (prior.recipient == null) return { ...info, state: 'revoked' }
    if (!info.allowed || !this.live(a, row, prior)) return { ...info, state: 'blocked' }
    return {
      ...info,
      recipient: prior.recipient,
      state: row.state === 'succeeded' ? 'available' : 'waiting',
    }
  }
  private available(a: Db03Actor, item: Views['JobRecipientView']) {
    const row = this.db.jobs.jobGet({ tenantId: a.tenant, jobId: item.job_id })
    if (
      !row ||
      a.actor !== item.recipient ||
      a.identityEpoch !== item.identity_epoch ||
      !this.shareable(a, row) ||
      !this.live(a, row, item)
    )
      return null
    const saved = this.db.jobs.jobAnswer({ tenantId: a.tenant, jobId: row.job_id, attemptId: row.attempt_id })
    return saved?.phase === 'whole' ? row : null
  }
  private inbox(a: Db03Actor, input: Json): Json {
    only(input, 'after')
    let after = Object.hasOwn(input, 'after') ? id(input, 'after') : ''
    const items: Json[] = []
    for (;;) {
      const records = this.db.jobs.jobInbox({
        tenantId: a.tenant,
        recipient: a.actor,
        spaceId: a.space,
        deliveryId: after,
      })
      for (const item of records) {
        after = item.delivery_id
        const row = this.available(a, item)
        if (!row) continue
        if (items.length === 50) return { items, more: true }
        items.push({ deliveryId: after, completedMs: row.updated_ms })
      }
      if (records.length < 100) return { items, more: false }
    }
  }
  private shareable(a: Db03Actor, job: Views['JobGetView']) {
    const { db, access } = this
    const { tenant, space } = a,
      owner = job.actor
    if (
      !space ||
      space !== job.space_id ||
      job.channel !== 'chat' ||
      job.round !== 1 ||
      job.tool != null ||
      !['queued', 'running', 'succeeded'].includes(job.state) ||
      !access.eligible(tenant, owner, 'jobs.deliver') ||
      !access.eligible(tenant, owner, 'jobs.read')
    )
      return false
    const session = db.jobs.chatGet({ tenantId: tenant, sessionId: job.session_id })
    const sender = db.release.grantMember({ tenantId: tenant, spaceId: space, memberId: owner })
    if (
      !sender ||
      !session ||
      owner !== session.actor ||
      session.identity_epoch !== sender.identity_epoch ||
      session.membership_epoch !== sender.membership_epoch ||
      session.basis_id !== job.basis_id
    )
      return false
    let selected: Selection
    try {
      selected = this.deployments.current(a, session.basis_id, 'chat', true)
    } catch (error) {
      if (!(error instanceof Failure) || error.status >= 500) throw error
      return false
    }
    const { basis } = selected
    const original = session.fields.split(',')
    const allowed = basis.allowed_fields.split(',')
    if (
      !selected.deliverable ||
      basis.agent_id !== job.agent_id ||
      basis.version !== job.version ||
      basis.payer !== session.payer ||
      basis.grant_rev !== session.grant_rev ||
      basis.accepted_fields == null ||
      !original.includes('text') ||
      !original.includes('deliver') ||
      !original.every((value) => allowed.includes(value) && fields(basis).has(value))
    )
      return false
    const empty = (value: unknown) => value === undefined || (Array.isArray(value) && value.length === 0)
    const jobId = job.job_id
    if (db.jobs.jobFiles({ tenantId: tenant, jobId }).length) return false
    const sources = db.jobs.jobInputs({ tenantId: tenant, jobId })
    if (sources.length !== 1) return false
    // Only the sender opens the immutable input when designating a recipient.
    if (owner !== a.actor) return true
    const input = access.content(a, 'job-input', sources[0].content_id)
    return (
      !input.needsInput &&
      empty(input.citationIds) &&
      empty(input.fileIds) &&
      !('tool' in input) &&
      !('sessionId' in input) &&
      digest(input) === sources[0].digest
    )
  }
}
