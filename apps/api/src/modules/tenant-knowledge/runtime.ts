import { type Actor, type Deployment, Failure, hash, id, requireThat, shape } from './access.ts'
import type { PlatformDatabase } from './database.ts'
import { type JobFacts, scope, valid } from './job-facts.ts'
import type { TenantKnowledge } from './knowledge.ts'
import type { RuntimeJobsService } from './runtime-jobs.ts'
import type { WorkspaceService } from './workspace.ts'
import type { NodeGrant, Ticket } from './runtime-types.ts'
import { cleanup, digest, grant, mount, saved, ticket } from './runtime-protocol.ts'

type Context = {
  sessionId: string
  round: number
  question: string
  useKnowledge: boolean
  historyHash: string
}
type Data = Record<string, unknown>
type Plan = {
  u: Actor
  key: [string, string, string, string]
  ctx: Context
  remote: boolean
  prior: boolean
}

function answer(useKnowledge: boolean, items: Data[]) {
  if (!useKnowledge) return '隔离演练完成，本轮提问已保存。未调用模型。'
  if (!items.length) return '在获准资料中未找到匹配内容。'
  return '首条获准资料原文\n' + String(items[0].text)
}

export class RuntimeService {
  readonly #db: PlatformDatabase
  readonly #config: Deployment
  readonly #facts: JobFacts
  readonly #knowledge: TenantKnowledge
  readonly #jobs: RuntimeJobsService
  readonly #workspace: WorkspaceService
  constructor(
    config: Deployment,
    db: PlatformDatabase,
    facts: JobFacts,
    knowledge: TenantKnowledge,
    jobs: RuntimeJobsService,
    workspace: WorkspaceService,
  ) {
    this.#config = config
    this.#db = db
    this.#facts = facts
    this.#knowledge = knowledge
    this.#jobs = jobs
    this.#workspace = workspace
  }
  async handle(header: string | undefined, op: string, body: unknown, signal: AbortSignal) {
    const g = grant(this.#config, header)
    if (op === 'claim') {
      shape(body, 'requestId')
      return this.#db.transaction(() => this.#jobs.claim(g, id(body.requestId)))
    }
    requireThat(body && typeof body === 'object' && !Array.isArray(body))
    const input = body as Data,
      t = ticket(input.ticket)
    if (op === 'context') {
      shape(body, 'ticket')
      return this.context(header, g, t, signal)
    }
    return this.#db.transaction(() => {
      switch (op) {
        case 'status':
          shape(body, 'ticket')
          return this.#jobs.status(g, t)
        case 'mount':
          shape(body, 'ticket', 'mount', 'resourceId', 'mountProof')
          return this.#jobs.mount(g, t, mount(body.mount), id(body.resourceId), digest(body.mountProof))
        case 'freeze':
          shape(body, 'ticket')
          this.#jobs.verify(g, t)
          this.review(g, t)
          return this.#jobs.freeze(g, t)
        case 'save': {
          const data = saved(input)
          this.#jobs.verify(g, t)
          const evidence = this.review(g, t)
          valid(evidence.historyHash === data.historyHash)
          return this.#jobs.save(g, t, data)
        }
        case 'release':
        case 'abort': {
          const proofs = cleanup(input)
          const { state } = this.#jobs.status(g, t) as Data
          let abort = op === 'abort',
            output = ''
          if (!abort && state !== 'done' && state !== 'error') {
            valid(state === 'finalizing' && this.#workspace.version(g, t) > 0)
            try {
              this.#jobs.verify(g, t)
              const live = this.review(g, t)
              output = answer(live.useKnowledge, live.items)
            } catch {
              // A confirmed release can still be recorded after withdrawal; it cannot deliver content.
              abort = true
            }
          }
          if (abort) this.#db.run('ndReject', Date.now(), g.tenant, g.team, t.jobId, t.runId)
          return this.#jobs.release(g, t, proofs, abort, output)
        }
        default:
          throw new Failure('NOT_VISIBLE')
      }
    })
  }

  private owner(g: NodeGrant, t: Ticket) {
    const job = this.#db.get('cvJob', g.tenant, g.team, t.jobId)
    requireThat(job && job.current_attempt === t.attempt, 'NOT_VISIBLE')
    const u = this.#config.principal(g.tenant, g.team, String(job.owner_id)).identity
    this.#db.authorize(u)
    return { job, u }
  }
  private plan(g: NodeGrant, t: Ticket): Plan {
    this.#jobs.verify(g, t)
    const { job, u } = this.owner(g, t)
    valid(job.state === 'running')
    const question = String(this.#facts.request(u, t.jobId).text)
    const release = this.#db.get('cvSuite', ...scope(u), String(job.agent_id), Number(job.agent_ver))
    requireThat(release, 'CAPABILITY_UNAVAILABLE')
    const sessionId = String(job.session_id),
      round = Number(job.round_no)
    const previous = this.#workspace.plan(g, t)
    const historyHash = hash('history-v1', previous.historyHash, sessionId, String(round), question)
    const ctx = { sessionId, round, question, useKnowledge: release.use_kb === 1, historyHash }
    const key: [string, string, string, string] = [...scope(u), t.jobId, t.runId]
    const step = this.#db.get('ndStep', ...key)
    if (step) {
      valid(step.state === 'confirmed' && step.request_hash === historyHash)
      return { u, key, ctx, remote: false, prior: true }
    }
    const now = Date.now()
    this.#db.run('ndIntent', ...key, historyHash, now, now)
    return { u, key, ctx, remote: ctx.useKnowledge, prior: false }
  }
  private async context(header: string | undefined, g: NodeGrant, t: Ticket, signal: AbortSignal) {
    const db = this.#db
    const { u, key, ctx, remote, prior } = db.transaction(() => this.plan(g, t))
    const recheck = () => {
      requireThat(!signal.aborted, 'CAPABILITY_UNAVAILABLE')
      const current = grant(this.#config, header)
      requireThat(JSON.stringify(current) === JSON.stringify(g), 'FORBIDDEN')
      this.#jobs.verify(g, t)
      valid(this.#facts.job(u, t.jobId).state === 'running')
    }
    try {
      // Only this transition may send the question. A second caller cannot pass a pending intent.
      if (remote) await this.#knowledge.forRun(u, t.runId, ctx.question, signal, recheck)
      return db.transaction(() => {
        recheck()
        if (!prior) {
          const ref = this.#facts.put(u, 'job.retrieval', {
            historyHash: ctx.historyHash,
            useKnowledge: ctx.useKnowledge,
          })
          const proof = db.get('cvRead', ...scope(u), ref, 'job.retrieval')?.digest
          requireThat(typeof proof === 'string', 'CAPABILITY_UNAVAILABLE')
          valid(db.run('ndAccept', ref, proof, Date.now(), ...key) === 1)
        }
        return { ...ctx, items: this.review(g, t).items }
      })
    } catch (e) {
      if (!prior) db.transaction(() => db.run('ndReject', Date.now(), ...key))
      throw e
    }
  }

  private review(g: NodeGrant, t: Ticket) {
    const { u } = this.owner(g, t)
    return this.evidence(u, t.jobId, t.runId)
  }
  private evidence(u: Actor, jobId: string, run: string) {
    const team = scope(u)
    const step = this.#db.get('ndStep', ...team, jobId, run)
    requireThat(step?.state === 'confirmed' && typeof step.result_id === 'string', 'RECONFIRM_REQUIRED')
    const body = this.#db.get('cvRead', ...team, step.result_id, 'job.retrieval')
    requireThat(body && body.digest === step.proof_ref, 'NOT_VISIBLE')
    const { historyHash, useKnowledge } = this.#facts.read(u, step.result_id, 'job.retrieval')
    requireThat(historyHash === step.request_hash && typeof useKnowledge === 'boolean', 'NOT_VISIBLE')
    let items: Data[] = []
    if (useKnowledge) {
      requireThat(u.read, 'FORBIDDEN')
      const rows = this.#db.all('ndRetrieval', ...team, run, u.actor)
      const r = rows[0]
      requireThat(
        rows.length === 1 &&
          r?.access_rev === r.rev &&
          r.state === 'ready' &&
          this.#knowledge.readyBinding(u),
        'NOT_VISIBLE',
      )
      const refs = this.#db.all('ndSources', ...team, r.retrieval_id)
      requireThat(
        (r.result === 'empty' && !refs.length) || (r.result === 'hit' && refs.length > 0 && refs.length <= 4),
        'NOT_VISIBLE',
      )
      items = refs.map((ref) => this.#knowledge.readForRun(u, String(ref.excerpt_id)) as Data)
    }
    return { historyHash, useKnowledge, items }
  }
  answer(header: string | undefined, body: unknown, checkOnly = false) {
    const u = this.#config.authenticate(header).identity
    shape(body, 'jobId')
    const jobId = id(body.jobId)
    return this.#db.transaction(() => {
      this.#db.authorize(u)
      const row = this.#db.get('ndAnswer', ...scope(u), jobId, u.actor)
      requireThat(row, 'NOT_VISIBLE')
      const { items, useKnowledge } = this.evidence(u, jobId, String(row.run_id))
      const { text } = this.#facts.read(u, String(row.body_id), 'job.answer')
      requireThat(
        typeof text === 'string' &&
          row.utf16_end === text.length &&
          row.prefix_hash === hash(text) &&
          text === answer(useKnowledge, items),
        'NOT_VISIBLE',
      )
      if (checkOnly) return { visible: true }
      this.#db.audit(u, 'job.answer', 'allowed', jobId, String(row.run_id))
      return { text, items }
    })
  }
}
