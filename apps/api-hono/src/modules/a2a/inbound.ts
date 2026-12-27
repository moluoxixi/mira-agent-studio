import type { Views } from '../core/public.ts'
import {
  Failure,
  asObject,
  changed,
  digest,
  found,
  hash,
  id,
  list,
  only,
  positive,
  shape,
  string,
  text,
  type Database,
  type Db03Actor,
  type Json,
} from '../core/public.ts'
import type { Db03Access, DeliveryProof } from '../access/public.ts'
import { message } from './protocol.ts'

type Client = {
  key: string
  tenant: string
  application: string
  audience: string
  subject: string
  actor: string
  space: string
  agent: string
  version: number
  epoch: number
  expires: number
}
export type A2aDeployments = {
  current(
    a: Db03Actor,
    basisId: string,
    purpose: 'a2a',
    continuing: boolean,
  ): { basis: Views['GrantGetView']; agent: string; version: number; config: Json }
  visible(a: Db03Actor, agent: string | null, purpose: 'a2a'): { config: Json; summary: () => Json }[]
}
export type A2aJobs = {
  submit(a: Db03Actor, input: Json, channel: 'a2a'): Json
  cancelInbound(a: Db03Actor, job: string, requestId: string): void
  requireJob(a: Db03Actor, job: string): Views['JobGetView']
  answer(a: Db03Actor, job: string): Json
}

const states = new Map([
  ['queued', 'SUBMITTED'],
  ['succeeded', 'COMPLETED'],
  ['cancelled', 'CANCELED'],
  ['needs_input', 'INPUT_REQUIRED'],
  ['confirm', 'INPUT_REQUIRED'],
  ['rejected', 'REJECTED'],
  ['failed', 'FAILED'],
])
export function standalone(config: Json) {
  return (
    config.collaborators == null || (Array.isArray(config.collaborators) && config.collaborators.length === 0)
  )
}

// The installation binds an external subject to a member, a space and an exact release. No browser session is minted.
export class Inbound {
  private readonly clients = new Map<string, Client>()
  private readonly db: Database
  private readonly access: Db03Access
  private readonly deployments: A2aDeployments
  private readonly jobs: A2aJobs
  constructor(db: Database, access: Db03Access, deployments: A2aDeployments, jobs: A2aJobs) {
    this.db = db
    this.access = access
    this.deployments = deployments
    this.jobs = jobs
    for (const row of access.config.tenants) {
      if (!('a2aClients' in row)) continue
      const binding = asObject(row.a2aEvents),
        tenant = id(row, 'tenant')
      for (const c of list(row, 'a2aClients', 1000).map(asObject)) {
        shape(c, 'application', 'audience', 'subject', 'actor', 'space', 'agentId', 'version', 'expiresMs')
        const application = id(c, 'application'),
          audience = id(c, 'audience'),
          subject = text(c, 'subject', 256)
        const actor = id(c, 'actor'),
          space = id(c, 'space'),
          agent = id(c, 'agentId')
        const version = positive(c, 'version'),
          epoch = positive(binding, 'epoch'),
          expires = positive(c, 'expiresMs')
        const key = hash(
          tenant,
          application,
          audience,
          subject,
          actor,
          space,
          agent,
          String(version),
          String(epoch),
        )
        if (
          application !== id(binding, 'source') ||
          audience !== id(binding, 'audience') ||
          this.clients.has(key)
        )
          throw Failure.invalid()
        this.clients.set(key, {
          key,
          tenant,
          application,
          audience,
          subject,
          actor,
          space,
          agent,
          version,
          epoch,
          expires,
        })
      }
    }
    access.registerA2aValidator((a) => this.validate(a))
  }

  private validate(a: Db03Actor) {
    const client = this.clients.get(a.sessionId.slice(4))
    if (
      !a.sessionId.startsWith('a2a:') ||
      !client ||
      a.actor !== client.actor ||
      client.tenant !== a.tenant ||
      client.space !== a.space ||
      client.expires <= Date.now() ||
      !this.access.eligible(a.tenant, a.actor, 'a2a.inbound')
    )
      throw Failure.forbidden()
  }

  private actor(proof: DeliveryProof, meta: Json): Db03Actor {
    shape(meta, 'application', 'audience', 'subject', 'agentId', 'version', 'basisId')
    if (proof.source !== id(meta, 'application') || proof.audience !== id(meta, 'audience'))
      throw Failure.forbidden()
    const subject = text(meta, 'subject', 256),
      agent = id(meta, 'agentId'),
      version = positive(meta, 'version')
    let matched: Client | undefined
    for (const client of this.clients.values()) {
      if (
        client.tenant === proof.tenant &&
        client.application === proof.source &&
        client.audience === proof.audience &&
        client.subject === subject &&
        client.agent === agent &&
        client.version === version &&
        client.epoch === proof.epoch
      ) {
        if (matched) throw Failure.forbidden()
        matched = client
      }
    }
    if (!matched) throw Failure.forbidden()
    const member = found(this.db.access.accessCurrent({ tenantId: proof.tenant, memberId: matched.actor }))
    const a = {
      tenant: proof.tenant,
      actor: matched.actor,
      space: matched.space,
      sessionId: 'a2a:' + matched.key,
      identityEpoch: member.identity_epoch,
      node: false,
    }
    this.access.require(a, 'a2a.inbound')
    const selected = this.deployments.current(a, id(meta, 'basisId'), 'a2a', true)
    const fields = selected.basis.accepted_fields ?? selected.basis.allowed_fields
    if (
      agent !== selected.agent ||
      version !== selected.version ||
      !standalone(selected.config) ||
      typeof fields !== 'string' ||
      !fields.split(',').includes('text')
    )
      throw Failure.forbidden()
    return a
  }

  receive(proof: DeliveryProof, input: Json) {
    return this.db.transaction(() => {
      this.access.consume('a2a', proof)
      shape(input, 'jsonrpc', 'id', 'method', 'params')
      if (input.jsonrpc !== '2.0') throw Failure.invalid()
      const method = string(input, 'method'),
        params = asObject(input.params),
        meta = asObject(params.metadata)
      const a = this.actor(proof, meta),
        basis = id(meta, 'basisId'),
        envelope = { jsonrpc: '2.0', id: id(input, 'id') }
      switch (method) {
        case 'SendMessage': {
          shape(params, 'metadata', 'message')
          const msg = asObject(params.message)
          only(msg, 'messageId', 'role', 'parts', 'contextId')
          if (msg.role !== 'ROLE_USER') throw Failure.invalid()
          const key = id(msg, 'messageId'),
            sum = digest(params)
          const previous = this.db.a2a.a2aInbound({
            tenantId: a.tenant,
            channelHash: a.sessionId,
            messageId: key,
          })
          let job: string
          if (previous) {
            if (sum !== previous.digest) throw new Failure(409, 'SUBMISSION_CONFLICT')
            job = previous.job_id
          } else {
            const ask: Json = { submissionId: hash(a.sessionId, key), text: message(msg) }
            if ('contextId' in msg) {
              const session = found(
                this.db.jobs.chatGet({ tenantId: a.tenant, sessionId: id(msg, 'contextId') }),
              )
              if (session.channel !== 'a2a' || basis !== session.basis_id) throw Failure.invisible()
              this.jobs.requireJob(a, session.latest_job)
              ask.sessionId = id(msg, 'contextId')
              ask.expectedRound = session.round
            } else {
              ask.agentId = id(meta, 'agentId')
              ask.version = positive(meta, 'version')
              ask.basisId = basis
            }
            job = id(this.jobs.submit(a, ask, 'a2a'), 'jobId')
            changed(
              this.db.a2a.a2aAccept({
                tenantId: a.tenant,
                channelHash: a.sessionId,
                messageId: key,
                digest: sum,
                actor: a.actor,
                agentId: id(meta, 'agentId'),
                version: positive(meta, 'version'),
                basisId: basis,
                jobId: job,
                acceptedMs: Date.now(),
              }),
            )
          }
          return { ...envelope, result: { task: this.task(a, job) } }
        }
        case 'GetTask':
        case 'CancelTask': {
          shape(params, 'id', 'metadata')
          const job = id(params, 'id')
          found(
            this.db.a2a.a2aByJob({
              tenantId: a.tenant,
              channelHash: a.sessionId,
              jobId: job,
              basisId: basis,
            }),
          )
          if (method === 'CancelTask') this.jobs.cancelInbound(a, job, envelope.id)
          return { ...envelope, result: this.task(a, job) }
        }
        case 'ListTasks': {
          only(params, 'metadata', 'pageToken', 'pageSize')
          const after = 'pageToken' in params ? id(params, 'pageToken') : ''
          const count = 'pageSize' in params ? positive(params, 'pageSize') : 20
          if (count > 100) throw Failure.invalid()
          const rows = this.db.a2a.a2aTasks({
            tenantId: a.tenant,
            channelHash: a.sessionId,
            basisId: basis,
            jobId: after,
            take: count + 1,
          })
          const tasks = rows.slice(0, count).map((r) => this.task(a, r.job_id))
          return {
            ...envelope,
            result: {
              tasks,
              pageSize: count,
              ...(rows.length > count ? { nextPageToken: tasks.at(-1)!.id } : {}),
            },
          }
        }
        default:
          throw Failure.invalid()
      }
    })
  }

  private task(a: Db03Actor, job: string) {
    const item = this.jobs.requireJob(a, job)
    const state = states.get(item.state) ?? 'WORKING'
    return {
      id: job,
      contextId: item.session_id,
      status: { state: 'TASK_STATE_' + state },
      ...(state === 'COMPLETED'
        ? { artifacts: [{ artifactId: job, parts: [{ text: string(this.jobs.answer(a, job), 'text') }] }] }
        : {}),
    }
  }
}
