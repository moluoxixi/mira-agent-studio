import { randomUUID } from 'node:crypto'
import { type Actor, type Deployment, Failure, hash, id, positive, requireThat, shape } from './access.ts'
import type { PlatformDatabase } from './database.ts'
import { type JobFacts, scope, valid } from './job-facts.ts'
import { loadEnvironments } from './environments-registry.ts'

type Initial = { agentId: string; agentVersion: number }
type Next = { sessionId: string; expectedRound: number }
type Row = Record<string, unknown>
interface Admission {
  queue(u: Actor, jobId: string, attempt: number, agentId: string): string
}

function submission(body: unknown) {
  const next = body !== null && typeof body === 'object' && Object.hasOwn(body, 'sessionId')
  const versioned = !!body && typeof body === 'object' && Object.hasOwn(body, 'expectedKnowledgeRevision')
  shape(
    body,
    'submissionId',
    'text',
    ...(next ? ['sessionId', 'expectedRound'] : ['agentId', 'agentVersion']),
    ...(versioned ? ['expectedKnowledgeRevision'] : []),
  )
  const expected = versioned ? positive(body.expectedKnowledgeRevision) : undefined
  const submissionId = id(body.submissionId),
    text = body.text
  requireThat(
    typeof text === 'string' &&
      !!text.trim() &&
      [...text].length <= 5000 &&
      !/[\u0000\uD800-\uDFFF]/u.test(text),
  )
  const origin: Initial | Next = next
    ? { sessionId: id(body.sessionId), expectedRound: positive(body.expectedRound) }
    : { agentId: id(body.agentId), agentVersion: positive(body.agentVersion) }
  const baseHash =
    'sessionId' in origin
      ? hash('web-submit-v1', 'next', origin.sessionId, String(origin.expectedRound), text)
      : hash('web-submit-v1', 'first', origin.agentId, String(origin.agentVersion), text)
  const requestHash = expected ? hash('web-submit-revision-v1', baseHash, String(expected)) : baseHash
  return { submissionId, text, origin, requestHash, expected }
}

function snapshot(row: Row) {
  return {
    sessionId: row.session_id,
    jobId: row.job_id,
    attempt: row.current_attempt,
    state: row.state,
    revision: row.rev,
    round: row.round_no,
  }
}

export class ConversationsService {
  readonly #config: Deployment
  readonly #db: PlatformDatabase
  readonly #facts: JobFacts
  readonly #admission: Admission
  constructor(config: Deployment, db: PlatformDatabase, facts: JobFacts, admission: Admission) {
    this.#config = config
    this.#db = db
    this.#facts = facts
    this.#admission = admission
  }

  handle(auth: string | undefined, op: string, body: unknown) {
    const u = this.#config.authenticate(auth).identity
    if (op === 'agents' || op === 'submit') {
      // A withdrawal must survive a failed submission. Replay still works while a suite is offline.
      const known = this.#db.transaction(() => {
        this.#db.authorize(u)
        if (op === 'submit') {
          const prior = this.replay(u, submission(body))
          if (prior) return prior
        }
        loadEnvironments(this.#db, u)
      })
      if (known) return known
    }
    return this.#db.transaction(() => {
      const current = this.#config.authenticate(auth).identity
      requireThat(
        u.tenant === current.tenant && u.team === current.team && u.actor === current.actor,
        'FORBIDDEN',
      )
      this.#db.authorize(current)
      switch (op) {
        case 'agents':
          shape(body)
          return this.agents(current)
        case 'submit':
          return this.accept(current, submission(body))
        case 'status':
          shape(body, 'jobId')
          return this.status(current, id(body.jobId))
        case 'list':
          shape(body)
          return {
            items: this.#db.all('cvHistory', ...scope(current), current.actor).map((row) => ({
              ...snapshot(row),
              agentId: row.agent_id,
              agentVersion: row.agent_ver,
              text: this.#facts.read(current, String(row.request_body), 'job.submission').text,
            })),
          }
        default:
          throw new Failure('NOT_VISIBLE')
      }
    })
  }
  private agents(u: Actor) {
    const items: Row[] = []
    for (const row of this.#db.all('cvListAgents', ...scope(u))) {
      const agentId = String(row.agent_id),
        agentVersion = Number(row.agent_ver)
      try {
        const plan = this.#facts.resolve(u, agentId, agentVersion)
        const root = plan.paths[0]
        const spec = this.#db.get('cvRead', ...scope(u), root.spec, 'env.agent')
        requireThat(
          spec?.cipher_body instanceof Uint8Array && typeof spec.digest === 'string',
          'CAPABILITY_UNAVAILABLE',
        )
        const data = this.#config.open(
          { ...u, actor: '@environments' },
          root.spec,
          spec.cipher_body,
          spec.digest,
        ) as Row
        items.push({ agentId, agentVersion, name: data.name, useKnowledge: root.knowledge })
      } catch (err) {
        if (
          !(err instanceof Failure) ||
          !['FORBIDDEN', 'NOT_VISIBLE', 'CAPABILITY_UNAVAILABLE', 'RECONFIRM_REQUIRED'].includes(err.code)
        )
          throw err
      }
    }
    return { items }
  }
  private status(u: Actor, jobId: string) {
    const job = this.#facts.job(u, jobId)
    requireThat(job.owner_id === u.actor, 'NOT_VISIBLE')
    return snapshot(job)
  }
  private replay(u: Actor, input: ReturnType<typeof submission>) {
    const prior = this.#db.get('cvOnce', ...scope(u), u.actor, input.submissionId)
    if (!prior) return
    requireThat(prior.request_hash === input.requestHash, 'SUBMISSION_CONFLICT')
    return this.status(u, String(prior.job_id))
  }
  private accept(u: Actor, input: ReturnType<typeof submission>) {
    const prior = this.replay(u, input)
    if (prior) return prior
    const { origin, text, submissionId, requestHash } = input
    const now = Date.now(),
      team = scope(u)
    let sessionId: string,
      agentId: string,
      agentVersion: number,
      round: number,
      plan: ReturnType<JobFacts['resolve']>
    if ('sessionId' in origin) {
      sessionId = origin.sessionId
      const row = this.#db.get('cvExisting', ...team, sessionId, u.actor)
      requireThat(row, 'NOT_VISIBLE')
      valid(row.current_round === origin.expectedRound && row.state === 'open')
      agentId = String(row.agent_id)
      agentVersion = Number(row.agent_ver)
      round = origin.expectedRound + 1
      plan = this.#facts.resolve(u, agentId, agentVersion)
      this.#facts.recheck(u, sessionId, String(row.binding_hash), plan)
      valid(this.#db.run('cvContinue', now, ...team, sessionId, u.actor, origin.expectedRound) === 1)
    } else {
      sessionId = randomUUID()
      agentId = origin.agentId
      agentVersion = origin.agentVersion
      round = 1
      const latest = this.#db.get('cvVersion', ...team, agentId)?.latest
      requireThat(latest, 'NOT_VISIBLE')
      valid(latest === agentVersion)
      plan = this.#facts.resolve(u, agentId, agentVersion)
      this.#db.run('cvStart', ...team, sessionId, u.actor, agentId, agentVersion, plan.fingerprint, now, now)
      this.#facts.persist(u, sessionId, plan)
    }
    if (plan.knowledgeRevision && input.expected !== undefined)
      valid(plan.knowledgeRevision === input.expected)
    const jobId = randomUUID()
    const content = this.#facts.put(u, 'job.submission', {
      submissionId,
      text,
      agentId,
      agentVersion,
      knowledgeRevision: plan.knowledgeRevision,
      ...('sessionId' in origin ? origin : {}),
    })
    const context = this.#facts.put(u, 'job.context', { binding: plan.fingerprint, round })
    this.#db.run(
      'cvCreateJob',
      ...team,
      jobId,
      sessionId,
      round,
      agentId,
      agentVersion,
      plan.auth,
      context,
      now,
      now,
    )
    this.#db.run('cvSubmit', ...team, u.actor, submissionId, requestHash, content, sessionId, jobId, now)
    this.#db.run('cvAttempt', ...team, jobId, now, now)
    this.#facts.event(u, jobId, 1, 'submitted', { round })
    this.#admission.queue(u, jobId, 1, agentId)
    this.#db.audit(u, 'job.submit', 'allowed', jobId, submissionId, requestHash, null, 1)
    return this.status(u, jobId)
  }
}
