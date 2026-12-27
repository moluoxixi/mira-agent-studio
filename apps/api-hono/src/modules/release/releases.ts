import { TrialJudge } from './trial-check.ts'
import { bindingKey, isToolSet } from '@mira/contracts/tool-binding'
import { recordCapability, localFact, withdrawCapabilities } from '../capabilities/public.ts'
import type { Views } from '../core/public.ts'
import { requiresTwoReviews } from '@mira/contracts/agent-studio'
import {
  Database,
  Failure,
  type Db03Actor,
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
import type { Db03Agents } from './agents.ts'
import { binding } from './agent-content.ts'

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
  judge?: TrialJudge
  sampleRevision: number
  stream: boolean
}
export type TrialDelivery = {
  started(runId: string, mode: string): void
  snapshot(answer: string): void
  received(answer: string): Promise<boolean>
}
export type TrialCall = (delivery?: TrialDelivery) => Promise<Json>
const maxAge = 86400000
function summary(row: Views['AgentCandidateView']) {
  return {
    reviewId: row.review_id,
    digest: row.digest,
    agentId: row.agent_id,
    draftId: row.draft_id,
    draftRevision: row.draft_rev,
    author: row.author,
    title: row.title,
    revision: row.revision,
    state: row.state,
    verified: row.verified === 1,
    votesRequired: row.votes,
    ...(row.reserved_version != null ? { reservedVersion: row.reserved_version } : {}),
    ...(row.published_version != null ? { version: row.published_version } : {}),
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
      for (const row of db.release.agentInterrupted({ tenantId: tenant })) {
        const owner = {
          tenant,
          actor: row.actor,
          space: row.space_id,
          sessionId: '',
          identityEpoch: 0,
          node: false,
        }
        db.transaction(() => this.finish(owner, row.run_id, row.allocation_id, 'failed'))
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
        revision(input, row.draft_rev)
        const samples = this.agents.samples(a, agent, row.author)
        const config = this.agents.assets.config(a, row)
        const evidence = this.agents.evidence(a, row, config, samples.revision)
        const status = this.check(a, row, samples, config, evidence)
        const pending = this.inProgress(a, row, evidence)
        return pending
          ? {
              ...status,
              review: summary(
                found(
                  db.release.agentCandidate({ tenantId: a.tenant, spaceId: s, reviewId: pending.review_id }),
                ),
              ),
            }
          : status
      })
    }
    if (
      (op === 'agents.trial' && !('lookupOnly' in input)) ||
      ['agents.submit', 'agents.publish'].includes(op) ||
      (op === 'agents.decide' && input.decision === 'approved')
    )
      await this.agents.refreshTools(a, op, input)
    if (op === 'agents.trial') return this.trial(a, input)
    if (op === 'agents.reviewList')
      return db.transaction(() => {
        shape(input)
        access.require(a, op)
        const person = access.person(a.tenant, a.actor)
        const items = db.release.agentCandidates({ tenantId: a.tenant, spaceId: s }).map((row) => {
          const votes = db.release.agentVotes({ tenantId: a.tenant, reviewId: row.review_id })
          const config = this.agents.assets.config(a, row)
          return {
            ...summary(row),
            votesCast: votes.length,
            canDecide:
              row.state === 'pending' &&
              access.permissions(a).has('agents.decide') &&
              person !== access.person(a.tenant, row.author) &&
              !votes.some((v) => v.person_hash === person),
            delivery: string(config, 'delivery'),
            execution: string(config, 'execution'),
            knowledge: 'knowledgeRevision' in config,
            collaborators: Array.isArray(config.collaborators) ? config.collaborators.length : 0,
            inventoryReviewers: Array.isArray(config.collaborators)
              ? config.collaborators.filter((edge) => asObject(edge).inventory === true).length
              : 0,
            tools: config.tools,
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
        changed(
          db.release.agentWithdraw({ withdrawnMs: Date.now(), tenantId: a.tenant, agentId: agent, version }),
        )
        withdrawCapabilities(db, a, space(a), 'agent', agent, version)
        return { agentId: agent, version, state: 'withdrawn' }
      }
      return this.review(a, op, input)
    })
  }

  private trial(a: Db03Actor, input: Json): TrialCall {
    write(
      input,
      'agentId',
      'draftId',
      'question',
      'sampleId',
      'delivery',
      'expectedSampleRevision',
      'lookupOnly',
    )
    if ('sampleId' in input === 'question' in input) throw Failure.invalid()
    const { db, access, agents, runtime } = this,
      s = space(a),
      t = a.tenant
    const agent = id(input, 'agentId'),
      draftId = id(input, 'draftId')
    let pending: Trial | undefined
    const { runId } = access.resourceCommand(a, 'agents.trial', input, () => {
      const row = agents.draft(a, agent, draftId),
        rev = row.draft_rev
      revision(input, rev)
      const config = agents.assets.config(a, row),
        samples = agents.samples(a, agent, row.author)
      checkSamples(input, samples.revision)
      const evidence = agents.evidence(a, row, config, samples.revision)
      const mode =
        'delivery' in input ? choice(input, 'delivery', 'whole', 'stream') : string(config, 'delivery')
      const sampleId = 'sampleId' in input ? id(input, 'sampleId') : ''
      const sample = sampleId ? found(samples.items.find((item) => item.id === sampleId)) : null
      const question = sample ? string(sample, 'question') : plain(text(input, 'question', 5000), 5000)
      const prompt = agents.assets.instructions(a, s, config) + '\n\n' + question
      const run = Database.id(),
        environment = id(config, 'environmentId')
      const envRev = runtime.requireEnvironment(a, environment),
        now = Date.now()
      changed(
        db.model.testStart({
          tenantId: t,
          runId: run,
          kind: 'candidate',
          targetId: draftId,
          targetRev: rev,
          digest: evidence,
          actor: a.actor,
          spaceId: s,
          createdMs: now,
        }),
      )
      changed(
        db.release.agentTrial({
          tenantId: t,
          runId: run,
          draftId,
          draftRev: rev,
          sampleRev: samples.revision,
          sampleId,
          fingerprint: sample ? digest(sample) : hash(question),
          delivery: mode,
          evidence,
        }),
      )
      const allocation = runtime.isolated(a, run, environment, 'trial', agent)
      changed(
        db.model.testAllocate({
          tenantId: t,
          runId: run,
          allocationId: allocation,
          environmentId: environment,
          revision: envRev,
          createdMs: now,
        }),
      )
      pending = {
        runId: run,
        allocation,
        fingerprint: evidence,
        sampleRevision: samples.revision,
        expected: sample ? string(sample, 'contains') : null,
        prompt,
        ...(sample?.check ? { judge: agents.judge(a, sample, run, config) } : {}),
        model: binding(s, agent, config),
        stream: mode === 'stream',
      }
      return { runId: run }
    })
    const result = () =>
      db.transaction(() => {
        access.require(a, 'agents.trial')
        const draft = agents.draft(a, agent, draftId)
        if ('lookupOnly' in input) {
          revision(input, draft.draft_rev)
          checkSamples(input, agents.samples(a, agent, draft.author).revision)
        }
        const row = found(db.release.agentResult({ tenantId: t, runId, actor: a.actor, spaceId: s }))
        const result: Json = { runId, state: row.state, delivery: row.delivery }
        if (row.proof_id != null) {
          const proof = access.content(a, 'test-result', row.proof_id)
          result.answer = proof.answer
          if (proof.report) result.report = proof.report
        }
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
    const { judge } = trial
    const validate = (live = true) => {
      access.require(a, 'agents.trial')
      const row = agents.draft(a, trial.model.agent, id(input, 'draftId'))
      revision(input, row.draft_rev)
      const samples = agents.samples(a, trial.model.agent, row.author)
      const active = found(
        db.runtime.runtimeByOwner({ tenantId: a.tenant, ownerId: a.actor, runId: trial.allocation }),
      )
      if (
        active.expires_ms <= Date.now() ||
        active.outcome != null ||
        samples.revision !== trial.sampleRevision
      )
        throw conflict()
      if (
        live &&
        trial.fingerprint !== agents.evidence(a, row, agents.assets.config(a, row), samples.revision)
      )
        throw conflict()
    }
    // A model response may outlast the short gateway snapshot. Do not forward partial
    // structured answers. Fetch live authorization before each next step and receipt.
    const recheck = () => validate(!judge)
    const refresh = async () => {
      await agents.refreshTools(a, 'agents.trial', input, true)
      db.transaction(() => validate())
    }
    let answer: string | undefined,
      state = 'failed'
    try {
      delivery?.started(trial.runId, trial.stream ? 'stream' : 'whole')
      if (judge?.ok) {
        const plan = await this.models.generate(
          a,
          hash('trial.plan', trial.runId),
          'trial',
          trial.model,
          trial.prompt + judge.planPrompt(),
          recheck,
        )
        await refresh()
        judge.read(plan)
      }
      let generated = '隔离试跑未通过，请查看核对结果。'
      if (!judge || judge.ok) {
        generated = await this.models.generate(
          a,
          trial.runId,
          'trial',
          trial.model,
          trial.prompt + (judge?.rowsPrompt() ?? ''),
          recheck,
          trial.stream
            ? (value) => {
                if (!judge) delivery?.snapshot(value)
              }
            : null,
        )
        if (judge) {
          await refresh()
          judge.grade(generated)
          if (trial.stream) delivery?.snapshot(generated)
        }
      }
      if (delivery && !(await delivery.received(generated))) return
      if (judge && delivery) await refresh()
      answer = generated
      if (judge ? judge.ok : trial.expected === null || answer.includes(trial.expected)) state = 'verified'
    } catch (error) {
      if (!(error instanceof Failure)) throw error
      if (error.code === 'DELIVERY_UNKNOWN') state = 'unknown'
      else if ([401, 403].includes(error.status)) state = 'rejected'
    } finally {
      db.transaction(() => {
        if (answer !== undefined) {
          try {
            validate()
          } catch (error) {
            if (!(error instanceof Failure)) throw error
            return this.finish(a, trial.runId, trial.allocation, 'rejected')
          }
        }
        this.finish(a, trial.runId, trial.allocation, state, answer, judge)
      })
    }
  }

  private finish(
    a: Db03Actor,
    runId: string,
    allocation: string,
    state: string,
    answer?: string,
    judge?: TrialJudge,
  ) {
    const proof =
      answer === undefined ? null : this.access.putContent(a, 'test-result', { answer, ...judge?.evidence() })
    const now = Date.now()
    changed(this.db.model.testFinish({ state, finishedMs: now, proofId: proof, tenantId: a.tenant, runId }))
    changed(this.db.model.testRelease({ releasedMs: now, tenantId: a.tenant, runId }))
    this.runtime.releaseIsolated(a, allocation, state === 'verified')
  }

  private verified(
    a: Db03Actor,
    draft: Views['AgentCandidateView'] | Views['AgentDraftView'],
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
    draft: Views['AgentCandidateView'] | Views['AgentDraftView'],
    samples: ReturnType<Db03Agents['samples']>,
    config: Json,
    evidence: string,
  ) {
    const required =
      (this.required.get(a.tenant) ?? true) ||
      (this.db.enabled('upgrade') &&
        !!this.db.upgrade.upgradeTrial({ tenantId: a.tenant, spaceId: space(a), draftId: draft.draft_id }))
    const proofs = this.db.release.agentEvidence({
      tenantId: a.tenant,
      draftId: draft.draft_id,
      draftRev: draft.draft_rev,
      sampleRev: samples.revision,
      delivery: string(config, 'delivery'),
      evidence,
      spaceId: space(a),
      finishedMs: Date.now() - maxAge,
    })
    let missingRequired = 0
    for (const sample of samples.items) {
      if (!(sample.required ?? required)) continue
      const fingerprint = digest(sample)
      if (
        !proofs.some(
          (row) =>
            row.proof_id !== null &&
            row.sample_id === sample.id &&
            row.fingerprint === fingerprint &&
            (!sample.check ||
              TrialJudge.verified(this.access.content(a, 'test-result', row.proof_id), row.run_id, sample)),
        )
      )
        missingRequired++
    }
    return {
      draftRevision: draft.draft_rev,
      sampleRevision: samples.revision,
      delivery: config.delivery,
      missingRequired,
      needsTrial: missingRequired > 0 || (required && !proofs.length),
      verified: !missingRequired && !!proofs.length,
    }
  }

  private allocate(a: Db03Actor, agent: string) {
    const next = this.agents.ownSpace(a, agent).next_version
    changed(
      this.db.release.agentNumber({
        tenantId: a.tenant,
        spaceId: space(a),
        agentId: agent,
        nextVersion: next,
      }),
    )
    return next
  }

  private inProgress(a: Db03Actor, row: Views['AgentDraftView'], evidence: string) {
    return this.db.release.agentReviewInProgress({
      tenantId: a.tenant,
      spaceId: space(a),
      author: a.actor,
      draftId: row.draft_id,
      draftRev: row.draft_rev,
      evidence,
    })
  }

  private submit(a: Db03Actor, input: Json) {
    write(input, 'agentId', 'draftId', 'reserve', 'expectedSampleRevision')
    const { agents, db } = this,
      t = a.tenant,
      agent = id(input, 'agentId'),
      draft = id(input, 'draftId')
    const row = agents.draft(a, agent, draft)
    revision(input, row.draft_rev)
    const samples = agents.samples(a, agent, row.author),
      config = agents.assets.config(a, row)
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
      votes = isToolSet(config.tools) && requiresTwoReviews(config.tools) ? 2 : 1
    const stamp = hash(evidence, String(verified), String(reserved), String(votes))
    changed(
      db.content.reviewStart({
        tenantId: t,
        reviewId: review,
        spaceId: space(a),
        kind: 'agent',
        target: agent,
        digest: stamp,
        author: a.actor,
        submittedMs: Date.now(),
      }),
    )
    changed(
      db.release.agentSubmit({
        tenantId: t,
        reviewId: review,
        draftId: draft,
        draftRev: row.draft_rev,
        agentId: agent,
        reservedVersion: reserved,
        sampleRev: samples.revision,
        evidence,
        verified: verified ? 1 : 0,
        votes,
      }),
    )
    return summary(found(db.release.agentCandidate({ tenantId: t, spaceId: space(a), reviewId: review })))
  }

  private review(a: Db03Actor, op: string, input: Json) {
    if (op === 'agents.decide') write(input, 'reviewId', 'digest', 'decision')
    else write(input, 'reviewId', 'digest')
    const { db, access } = this,
      t = a.tenant,
      s = space(a),
      review = id(input, 'reviewId')
    const row = found(db.release.agentCandidate({ tenantId: t, spaceId: s, reviewId: review }))
    const next = revision(input, row.revision)
    if (row.digest !== string(input, 'digest') || row.published_version != null) throw conflict()
    const now = Date.now()
    if (op === 'agents.cancel')
      changed(db.release.agentCancel({ decidedMs: now, tenantId: t, reviewId: review, author: a.actor }))
    else if (op === 'agents.decide') {
      if (row.state !== 'pending') throw conflict()
      const person = access.person(t, a.actor),
        votes = db.release.agentVotes({ tenantId: t, reviewId: review })
      if (person === access.person(t, row.author) || votes.some((v) => v.person_hash === person))
        throw Failure.forbidden()
      const decision = choice(input, 'decision', 'approved', 'rejected')
      if (decision === 'approved') this.recheck(a, row)
      changed(
        db.release.agentVote({
          tenantId: t,
          reviewId: review,
          reviewer: a.actor,
          personHash: person,
          membershipEpoch: access.member(a, s),
          decision,
          votedMs: now,
        }),
      )
      if (decision === 'rejected' || votes.length + 1 === row.votes)
        changed(
          db.content.reviewDecide({
            state: decision,
            reviewer: a.actor,
            decidedMs: now,
            tenantId: t,
            spaceId: s,
            reviewId: review,
            kind: 'agent',
            digest: row.digest,
            author: a.actor,
          }),
        )
    } else if (op === 'agents.publish') this.publish(a, row, review, now)
    else throw Failure.invisible()
    changed(db.release.agentAdvance({ tenantId: t, reviewId: review, revision: next - 1 }))
    return summary(found(db.release.agentCandidate({ tenantId: t, spaceId: s, reviewId: review })))
  }

  private publish(a: Db03Actor, row: Views['AgentCandidateView'], review: string, now: number) {
    const { db, access } = this,
      t = a.tenant,
      s = space(a)
    if (row.state !== 'approved') throw conflict()
    if (a.actor !== row.author) throw Failure.forbidden()
    const votes = db.release.agentVotes({ tenantId: t, reviewId: review })
    if (votes.length !== row.votes) throw conflict()
    for (const vote of votes) {
      const reviewer = vote.reviewer,
        member = db.release.grantMember({ tenantId: t, spaceId: s, memberId: reviewer })
      if (
        !member ||
        vote.membership_epoch !== member.membership_epoch ||
        vote.decision !== 'approved' ||
        !access.eligible(t, reviewer, 'agents.decide') ||
        access.person(t, reviewer) !== vote.person_hash ||
        access.person(t, a.actor) === vote.person_hash
      )
        throw Failure.forbidden()
    }
    const config = this.recheck(a, row),
      agent = row.agent_id
    const version = row.reserved_version == null ? this.allocate(a, agent) : row.reserved_version
    const model = binding(s, agent, config)
    this.models.authorize(a, model, 'chat')
    const env = id(config, 'environmentId'),
      envRev = this.runtime.requireEnvironment(a, env)
    changed(
      db.release.agentPublish({
        tenantId: t,
        agentId: agent,
        version,
        reviewId: review,
        title: row.title,
        contentId: row.content_id,
        digest: row.draft_digest,
        publisher: a.actor,
        memberEpoch: access.member(a, s),
        identityEpoch: a.identityEpoch,
        modelId: model.id,
        modelVer: model.version,
        environmentId: env,
        environmentRev: envRev,
        publishedMs: now,
      }),
    )
    if (db.enabled('capabilities'))
      recordCapability(
        db,
        localFact(db, a, 'agent', agent, version, row.title, row.draft_digest),
        true,
        false,
        now,
      )
    const dependency = (type: string, key: string, rev: number) =>
      changed(
        db.release.agentDependency({
          tenantId: t,
          agentId: agent,
          version,
          kind: type,
          assetId: key,
          assetVer: rev,
          digest: hash(s, type, key, String(rev)),
        }),
      )
    dependency('environment', env, envRev)
    dependency('model', model.id, model.version)
    if (Array.isArray(config.collaborators) && config.collaborators.length)
      this.agents.collaborators.freeze(a, agent, version, config)
    if ('soul' in config) {
      const soul = asObject(config.soul)
      dependency('soul', id(soul, 'id'), positive(soul, 'version'))
    }
    if ('skills' in config)
      for (const item of list(config, 'skills', 32)) {
        const skill = asObject(item)
        dependency('skill', id(skill, 'id'), positive(skill, 'version'))
      }
    if (!isToolSet(config.tools)) throw Failure.invalid()
    for (const tool of config.tools) dependency('tool', bindingKey(tool), tool.toolVersion)
    if ('knowledgeRevision' in config)
      dependency('knowledge', 'tenant', positive(config, 'knowledgeRevision'))
  }

  private recheck(a: Db03Actor, row: Views['AgentCandidateView']) {
    if (row.archived !== 0 || Date.now() >= row.submitted_ms + maxAge) throw conflict()
    const config = this.agents.assets.config(a, row),
      samples = this.agents.samples(a, row.agent_id, row.author)
    const current = this.agents.evidence(a, row, config, samples.revision)
    if (row.evidence !== current) throw new Failure(409, 'STALE_CANDIDATE')
    if (this.verified(a, row, samples, config, current) !== (row.verified === 1)) throw conflict()
    return config
  }
}
