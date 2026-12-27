import { requiresTwoReviews } from '@mira/contracts/agent-studio'
import {
  Database,
  Failure,
  type Db03Actor,
  type Row,
  type Json,
  type Routes,
  amount,
  asObject,
  bool,
  changed,
  choice,
  conflict,
  digest,
  found,
  hash,
  id,
  ids,
  list,
  positive,
  revision,
  shape,
  space,
  string,
  text,
  write,
} from '../core/public.ts'
import { plain } from '../content/public.ts'
import type { Db03Access } from '../access/public.ts'
import type { Db03Runtime } from '../runtime/public.ts'
import type { Db03Model, ModelBinding } from '../model/public.ts'
import { binding, type Db03Agents } from './agents.ts'

function checkSamples(input: Json, revision: number) {
  if ('expectedSampleRevision' in input && amount(input, 'expectedSampleRevision') !== revision)
    throw new Failure(409, 'SAMPLE_SET_CHANGED')
}

type Trial = {
  runId: string
  allocation: string
  fingerprint: string
  expected: string | null
  prompt: string
  model: ModelBinding
  stream: boolean
}
export type TrialDelivery = {
  started(runId: string, mode: string): void
  snapshot(answer: string): void
  received(answer: string): Promise<boolean>
}
export type TrialCall = (delivery?: TrialDelivery) => Promise<Json>
const maxAge = 86400000
function summary(row: Row) {
  return {
    reviewId: row.text('review_id'),
    digest: row.text('digest'),
    agentId: row.text('agent_id'),
    draftId: row.text('draft_id'),
    draftRevision: row.number('draft_rev'),
    author: row.text('author'),
    title: row.text('title'),
    revision: row.number('revision'),
    state: row.text('state'),
    verified: row.number('verified') === 1,
    votesRequired: row.number('votes'),
    ...(row.fields.reserved_version != null ? { reservedVersion: row.number('reserved_version') } : {}),
    ...(row.fields.published_version != null ? { version: row.number('published_version') } : {}),
  }
}
export class Db03Releases {
  static readonly ROUTES: Routes = {
    agents: ['trial', 'readiness', 'submit', 'decide', 'publish', 'cancel', 'reviewList', 'withdraw'],
  }
  private readonly db: Database
  private readonly access: Db03Access
  private readonly agents: Db03Agents
  private readonly runtime: Db03Runtime
  private readonly models: Db03Model
  private readonly required = new Map<string, boolean>()

  constructor(db: Database, access: Db03Access, agents: Db03Agents, runtime: Db03Runtime, models: Db03Model) {
    this.db = db
    this.access = access
    this.agents = agents
    this.runtime = runtime
    this.models = models
    for (const tenant of db.config.tenants)
      this.required.set(id(tenant, 'tenant'), !('requireTests' in tenant) || bool(tenant, 'requireTests'))
    for (const tenant of this.required.keys()) {
      for (const row of db.all('agent.interrupted', tenant)) {
        const owner = {
          tenant,
          actor: row.text('actor'),
          space: row.text('space_id'),
          sessionId: '',
          identityEpoch: 0,
          node: false,
        }
        db.transaction(() => this.finish(owner, row.text('run_id'), row.text('allocation_id'), 'failed'))
      }
    }
  }
  async handle(a: Db03Actor, op: string, input: Json) {
    const { db, access } = this,
      s = space(a)
    if (op === 'agents.readiness') {
      shape(input, 'agentId', 'draftId', 'expectedRevision')
      await this.agents.refreshTools(a, op, input)
      return db.transaction(() => {
        access.require(a, 'agents.submit')
        const agent = id(input, 'agentId')
        const row = this.agents.draft(a, agent, id(input, 'draftId'))
        revision(input, row.number('draft_rev'))
        const samples = this.agents.samples(a, agent)
        const config = this.agents.config(a, row)
        const evidence = this.agents.evidence(a, row, config, samples.revision)
        const status = this.check(a, row, samples, config, evidence)
        const pending = this.inProgress(a, row, evidence)
        return pending
          ? {
              ...status,
              review: summary(found(db.one('agent.candidate', a.tenant, s, pending.text('review_id')))),
            }
          : status
      })
    }
    if (
      ['agents.trial', 'agents.submit', 'agents.publish'].includes(op) ||
      (op === 'agents.decide' && input.decision === 'approved')
    )
      await this.agents.refreshTools(a, op, input)
    if (op === 'agents.trial') return this.trial(a, input)
    if (op === 'agents.reviewList')
      return db.transaction(() => {
        shape(input)
        access.require(a, op)
        const person = access.person(a.tenant, a.actor)
        const items = db.all('agent.candidates', a.tenant, s).map((row) => {
          const votes = db.all('agent.votes', a.tenant, row.text('review_id'))
          const config = this.agents.config(a, row)
          return {
            ...summary(row),
            votesCast: votes.length,
            canDecide:
              row.text('state') === 'pending' &&
              access.permissions(a).has('agents.decide') &&
              person !== access.person(a.tenant, row.text('author')) &&
              !votes.some((v) => v.text('person_hash') === person),
            delivery: string(config, 'delivery'),
            execution: string(config, 'execution'),
            knowledge: 'knowledgeRevision' in config,
            collaborators: Array.isArray(config.collaborators) ? config.collaborators.length : 0,
            inventoryReviewers: Array.isArray(config.collaborators)
              ? config.collaborators.filter((edge) => asObject(edge).inventory === true).length
              : 0,
            tools: 'tools' in config ? ids(config, 'tools', 32) : [],
          }
        })
        return { items }
      })
    return access.command(a, op, input, () => {
      if (op === 'agents.submit') return this.submit(a, input)
      if (op === 'agents.withdraw') {
        write(input, 'agentId')
        const agent = id(input, 'agentId'),
          version = positive(input, 'expectedRevision')
        this.agents.ownSpace(a, agent)
        changed(db.update('agent.withdraw', Date.now(), a.tenant, agent, version))
        return { agentId: agent, version, state: 'withdrawn' }
      }
      return this.review(a, op, input)
    })
  }

  private trial(a: Db03Actor, input: Json): TrialCall {
    write(input, 'agentId', 'draftId', 'question', 'sampleId', 'delivery', 'expectedSampleRevision')
    if ('sampleId' in input === 'question' in input) throw Failure.invalid()
    const { db, access, agents, runtime } = this,
      s = space(a),
      t = a.tenant
    const agent = id(input, 'agentId'),
      draftId = id(input, 'draftId')
    let pending: Trial | undefined
    const { runId } = access.command(a, 'agents.trial', input, () => {
      const row = agents.draft(a, agent, draftId),
        rev = row.number('draft_rev')
      revision(input, rev)
      const config = agents.config(a, row),
        samples = agents.samples(a, agent)
      checkSamples(input, samples.revision)
      const evidence = agents.evidence(a, row, config, samples.revision)
      const mode =
        'delivery' in input ? choice(input, 'delivery', 'whole', 'stream') : string(config, 'delivery')
      const sampleId = 'sampleId' in input ? id(input, 'sampleId') : ''
      const sample = sampleId ? found(samples.items.find((item) => item.id === sampleId)) : null
      const question = sample ? string(sample, 'question') : plain(text(input, 'question', 5000), 5000)
      const prompt = agents.instructions(a, s, config) + '\n\n' + question
      const run = Database.id(),
        environment = id(config, 'environmentId')
      const envRev = runtime.requireEnvironment(a, environment),
        now = Date.now()
      changed(db.update('test.start', t, run, 'candidate', draftId, rev, evidence, a.actor, s, now))
      changed(
        db.update(
          'agent.trial',
          t,
          run,
          draftId,
          rev,
          samples.revision,
          sampleId,
          sample ? digest(sample) : hash(question),
          mode,
          evidence,
        ),
      )
      const allocation = runtime.isolated(a, run, environment, 'trial', agent)
      changed(db.update('test.allocate', t, run, allocation, environment, envRev, now))
      pending = {
        runId: run,
        allocation,
        fingerprint: evidence,
        expected: sample ? string(sample, 'contains') : null,
        prompt,
        model: binding(s, agent, config),
        stream: mode === 'stream',
      }
      return { runId: run }
    })
    const result = () =>
      db.transaction(() => {
        access.require(a, 'agents.trial')
        agents.draft(a, agent, draftId)
        const row = found(db.one('agent.result', t, runId, a.actor, s))
        const result: Json = { runId, state: row.text('state'), delivery: row.text('delivery') }
        if (row.fields.proof_id != null)
          result.answer = access.content(a, 'test-result', row.text('proof_id')).answer
        return result
      })
    if (!pending) {
      const prior = result()
      return async () => prior
    }
    const trial = pending
    return async (delivery) => {
      await this.run(a, input, trial, delivery)
      return result()
    }
  }

  private async run(a: Db03Actor, input: Json, trial: Trial, delivery?: TrialDelivery) {
    const { agents, access, db } = this
    const recheck = () => {
      access.require(a, 'agents.trial')
      const row = agents.draft(a, trial.model.agent, id(input, 'draftId'))
      revision(input, row.number('draft_rev'))
      const samples = agents.samples(a, trial.model.agent)
      if (trial.fingerprint !== agents.evidence(a, row, agents.config(a, row), samples.revision))
        throw conflict()
    }
    let answer: string | undefined,
      state = 'failed'
    try {
      delivery?.started(trial.runId, trial.stream ? 'stream' : 'whole')
      const generated = await this.models.generate(
        a,
        trial.runId,
        'trial',
        trial.model,
        trial.prompt,
        recheck,
        trial.stream ? (answer) => delivery?.snapshot(answer) : null,
      )
      if (delivery && !(await delivery.received(generated))) return
      answer = generated
      if (trial.expected === null || answer.includes(trial.expected)) state = 'verified'
    } catch (error) {
      if (!(error instanceof Failure)) throw error
      if (error.code === 'DELIVERY_UNKNOWN') state = 'unknown'
      else if ([401, 403].includes(error.status)) state = 'rejected'
    } finally {
      db.transaction(() => {
        if (answer !== undefined) {
          try {
            recheck()
            const active = found(db.one('runtime.byOwner', a.tenant, a.actor, trial.allocation))
            if (active.number('expires_ms') <= Date.now() || active.fields.outcome != null) throw conflict()
          } catch (error) {
            if (!(error instanceof Failure)) throw error
            return this.finish(a, trial.runId, trial.allocation, 'rejected')
          }
        }
        this.finish(a, trial.runId, trial.allocation, state, answer)
      })
    }
  }

  private finish(a: Db03Actor, runId: string, allocation: string, state: string, answer?: string) {
    const proof = answer === undefined ? null : this.access.putContent(a, 'test-result', { answer })
    const now = Date.now()
    changed(this.db.update('test.finish', state, now, proof, a.tenant, runId))
    changed(this.db.update('test.release', now, a.tenant, runId))
    this.runtime.releaseIsolated(a, allocation, state === 'verified')
  }

  private verified(
    a: Db03Actor,
    draft: Row,
    samples: ReturnType<Db03Agents['samples']>,
    config: Json,
    evidence: string,
  ) {
    const status = this.check(a, draft, samples, config, evidence)
    if (status.needsTrial) throw new Failure(409, 'TEST_REQUIRED')
    return status.verified
  }

  private check(
    a: Db03Actor,
    draft: Row,
    samples: ReturnType<Db03Agents['samples']>,
    config: Json,
    evidence: string,
  ) {
    const required = this.required.get(a.tenant) ?? true
    const proofs = this.db.all(
      'agent.evidence',
      a.tenant,
      draft.text('draft_id'),
      draft.number('draft_rev'),
      samples.revision,
      string(config, 'delivery'),
      evidence,
      a.space,
      Date.now() - maxAge,
    )
    let missingRequired = 0
    for (const sample of samples.items) {
      if (!(sample.required ?? required)) continue
      const fingerprint = digest(sample)
      if (
        !proofs.some((row) => row.text('sample_id') === sample.id && row.text('fingerprint') === fingerprint)
      )
        missingRequired++
    }
    return {
      draftRevision: draft.number('draft_rev'),
      sampleRevision: samples.revision,
      delivery: config.delivery,
      missingRequired,
      needsTrial: missingRequired > 0 || (required && !proofs.length),
      verified: !missingRequired && !!proofs.length,
    }
  }

  private allocate(a: Db03Actor, agent: string) {
    const next = this.agents.ownSpace(a, agent).number('next_version')
    changed(this.db.update('agent.number', a.tenant, a.space, agent, next))
    return next
  }

  private inProgress(a: Db03Actor, row: Row, evidence: string) {
    return this.db.one(
      'agent.reviewInProgress',
      a.tenant,
      a.space,
      a.actor,
      row.text('draft_id'),
      row.number('draft_rev'),
      evidence,
    )
  }

  private submit(a: Db03Actor, input: Json) {
    write(input, 'agentId', 'draftId', 'reserve', 'expectedSampleRevision')
    const { agents, db } = this,
      t = a.tenant,
      agent = id(input, 'agentId'),
      draft = id(input, 'draftId')
    const row = agents.draft(a, agent, draft)
    revision(input, row.number('draft_rev'))
    const samples = agents.samples(a, agent),
      config = agents.config(a, row)
    checkSamples(input, samples.revision)
    const evidence = agents.evidence(a, row, config, samples.revision)
    const verified = this.verified(a, row, samples, config, evidence)
    if (this.inProgress(a, row, evidence)) throw new Failure(409, 'REVIEW_PENDING')
    let reserved = null
    if (bool(input, 'reserve')) {
      this.access.require(a, 'agents.reserve')
      reserved = this.allocate(a, agent)
    }
    const review = Database.id(),
      votes = requiresTwoReviews('tools' in config ? ids(config, 'tools', 32) : []) ? 2 : 1
    const stamp = hash(evidence, String(verified), String(reserved), String(votes))
    changed(db.update('review.start', t, review, a.space, 'agent', agent, stamp, a.actor, Date.now()))
    changed(
      db.update(
        'agent.submit',
        t,
        review,
        draft,
        row.number('draft_rev'),
        agent,
        reserved,
        samples.revision,
        evidence,
        verified ? 1 : 0,
        votes,
      ),
    )
    return summary(found(db.one('agent.candidate', t, a.space, review)))
  }

  private review(a: Db03Actor, op: string, input: Json) {
    if (op === 'agents.decide') write(input, 'reviewId', 'digest', 'decision')
    else write(input, 'reviewId', 'digest')
    const { db, access } = this,
      t = a.tenant,
      s = space(a),
      review = id(input, 'reviewId')
    const row = found(db.one('agent.candidate', t, s, review))
    const next = revision(input, row.number('revision'))
    if (row.text('digest') !== string(input, 'digest') || row.fields.published_version != null)
      throw conflict()
    const now = Date.now()
    if (op === 'agents.cancel') changed(db.update('agent.cancel', now, t, review, a.actor))
    else if (op === 'agents.decide') {
      if (row.text('state') !== 'pending') throw conflict()
      const person = access.person(t, a.actor),
        votes = db.all('agent.votes', t, review)
      if (
        person === access.person(t, row.text('author')) ||
        votes.some((v) => v.text('person_hash') === person)
      )
        throw Failure.forbidden()
      const decision = choice(input, 'decision', 'approved', 'rejected')
      if (decision === 'approved') this.recheck(a, row)
      changed(db.update('agent.vote', t, review, a.actor, person, access.member(a, s), decision, now))
      if (decision === 'rejected' || votes.length + 1 === row.number('votes'))
        changed(
          db.update(
            'review.decide',
            decision,
            a.actor,
            now,
            t,
            s,
            review,
            'agent',
            row.text('digest'),
            a.actor,
          ),
        )
    } else if (op === 'agents.publish') this.publish(a, row, review, now)
    else throw Failure.invisible()
    changed(db.update('agent.advance', t, review, next - 1))
    return summary(found(db.one('agent.candidate', t, s, review)))
  }

  private publish(a: Db03Actor, row: Row, review: string, now: number) {
    const { db, access } = this,
      t = a.tenant,
      s = space(a)
    if (row.text('state') !== 'approved') throw conflict()
    if (a.actor !== row.text('author')) throw Failure.forbidden()
    const votes = db.all('agent.votes', t, review)
    if (votes.length !== row.number('votes')) throw conflict()
    for (const vote of votes) {
      const reviewer = vote.text('reviewer'),
        member = db.one('grant.member', t, s, reviewer)
      if (
        !member ||
        vote.number('membership_epoch') !== member.number('membership_epoch') ||
        vote.text('decision') !== 'approved' ||
        !access.eligible(t, reviewer, 'agents.decide') ||
        access.person(t, reviewer) !== vote.text('person_hash') ||
        access.person(t, a.actor) === vote.text('person_hash')
      )
        throw Failure.forbidden()
    }
    const config = this.recheck(a, row),
      agent = row.text('agent_id')
    const version =
      row.fields.reserved_version == null ? this.allocate(a, agent) : row.number('reserved_version')
    const model = binding(s, agent, config)
    this.models.authorize(a, model, 'chat')
    const env = id(config, 'environmentId'),
      envRev = this.runtime.requireEnvironment(a, env)
    changed(
      db.update(
        'agent.publish',
        t,
        agent,
        version,
        review,
        row.text('title'),
        row.text('content_id'),
        row.text('draft_digest'),
        a.actor,
        access.member(a, s),
        a.identityEpoch,
        model.id,
        model.version,
        env,
        envRev,
        now,
      ),
    )
    const dependency = (type: string, key: string, rev: number) =>
      changed(
        db.update('agent.dependency', t, agent, version, type, key, rev, hash(s, type, key, String(rev))),
      )
    dependency('environment', env, envRev)
    dependency('model', model.id, model.version)
    if (Array.isArray(config.collaborators) && config.collaborators.length)
      this.agents.collaboration().freeze(a, agent, version, config)
    if ('soul' in config) {
      const soul = asObject(config.soul)
      dependency('soul', id(soul, 'id'), positive(soul, 'version'))
    }
    if ('skills' in config)
      for (const item of list(config, 'skills', 32)) {
        const skill = asObject(item)
        dependency('skill', id(skill, 'id'), positive(skill, 'version'))
      }
    if ('tools' in config) for (const tool of ids(config, 'tools', 32)) dependency('tool', tool, 1)
    if ('knowledgeRevision' in config)
      dependency('knowledge', 'tenant', positive(config, 'knowledgeRevision'))
  }

  private recheck(a: Db03Actor, row: Row) {
    if (row.number('archived') !== 0 || Date.now() >= row.number('submitted_ms') + maxAge) throw conflict()
    const config = this.agents.config(a, row),
      samples = this.agents.samples(a, row.text('agent_id'))
    const current = this.agents.evidence(a, row, config, samples.revision)
    if (row.text('evidence') !== current) throw new Failure(409, 'STALE_CANDIDATE')
    if (this.verified(a, row, samples, config, current) !== (row.number('verified') === 1)) throw conflict()
    return config
  }
}
