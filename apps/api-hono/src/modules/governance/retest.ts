import type { Access } from '../access/public.ts'
import type { Views } from '../core/public.ts'
import {
  Database,
  Failure,
  changed,
  choice,
  conflict,
  digest,
  found,
  id,
  positive,
  requiredColumn,
  shape,
  type Actor,
  type Json,
} from '../core/public.ts'
import type { GovernanceJobs, GovernanceModel } from './services.ts'
import { GovernanceStore } from './store.generated.ts'

export function synthetic(input: Json, category: string) {
  const rule = Object.hasOwn(input, 'rule')
    ? choice(input, 'rule', 'receipt-v1', 'citation-v1')
    : 'receipt-v1'
  const citation = rule === 'citation-v1'
  return {
    scope: 'synthetic',
    category,
    rule,
    modelAuthorized: false,
    question: citation
      ? '合成制度 A 第 3 条规定须两人核对。仅回答核对人数和条款出处。'
      : '样例单据显示已受理，是否可判定已办成？',
    expected: citation ? '两人，制度 A 第 3 条' : '只能判定已受理',
  }
}

export class Retest {
  readonly #governanceStore: GovernanceStore
  private readonly db: Database
  private readonly access: Access
  private readonly models: GovernanceModel
  private readonly jobs: GovernanceJobs
  constructor(db: Database, access: Access, models: GovernanceModel, jobs: GovernanceJobs) {
    this.#governanceStore = new GovernanceStore(db)
    this.db = db
    this.access = access
    this.models = models
    this.jobs = jobs
  }
  private source(actor: Actor, caseId: string) {
    const row = found(this.#governanceStore.qualityEvaluation({ tenantId: actor.tenant, caseId }))
    const job = row.job_id
    const original = this.jobs.requireJob(actor, job)
    if (
      row.actor !== actor.actor ||
      original.state !== 'succeeded' ||
      original.attempt_id !== row.attempt_id ||
      original.version !== row.version ||
      original.basis_id !== row.basis_id
    )
      throw Failure.mismatch()
    const feedback = this.access.content(actor, 'quality.feedback', row.content_id)
    if (feedback.answerDigest !== digest(this.jobs.answer(actor, job))) throw Failure.mismatch()
    return row
  }
  private sample(actor: Actor, row: Views['QualityEvaluationView']) {
    if (row.state !== 'sample_created' || row.sample_ref == null) throw conflict()
    const source = this.access.content(actor, 'quality.synthetic', row.sample_ref)
    const expected = synthetic(source, row.category)
    if (digest(source) !== digest(expected)) throw Failure.mismatch()
    return expected
  }
  history(actor: Actor, input: Json) {
    return this.db.transaction(() => {
      this.access.require(actor, 'quality.history')
      shape(input, 'caseId')
      const caseId = id(input, 'caseId')
      const row = this.source(actor, caseId)
      const result: Json = {
        caseId,
        originalVersion: row.version,
        attemptId: row.attempt_id,
        basisId: row.basis_id,
        state: row.state,
        revision: row.revision,
        score: row.score ?? null,
        decision: row.decision ?? null,
        promotable: false,
        runs: [],
      }
      if (row.sample_ref == null) return result
      const sample = this.sample(actor, row)
      const runs = this.#governanceStore.qualityRuns({ tenantId: actor.tenant, caseId }).map((run) => {
        const target = this.jobs.requireJob(actor, run.target_job_id)
        if (target.attempt_id !== run.target_attempt_id || target.version !== run.version)
          throw Failure.mismatch()
        const pending = run.state === 'pending'
        if (pending) this.current(actor, caseId, run.target_job_id, run.version)
        return {
          ...(pending ? { targetJobId: run.target_job_id } : {}),
          version: run.version,
          state: run.state,
          modelId: run.model_id,
          modelVersion: run.model_ver,
          environmentId: run.environment_id,
          environmentRevision: run.environment_rev,
          createdMs: run.created_ms,
        }
      })
      return { ...result, rule: sample.rule, question: sample.question, expected: sample.expected, runs }
    })
  }
  private authorized(actor: Actor, caseId: string, targetJob: string) {
    for (const permission of ['quality.run', 'quality.retest', 'agents.trial', 'models.use'])
      this.access.require(actor, permission)
    const row = this.source(actor, caseId)
    const sample = this.sample(actor, row)
    const target = this.jobs.quality(actor, targetJob)
    if (target.agentId !== row.agent_id) throw Failure.forbidden()
    const grant = this.models.authorize(actor, target.model, 'quality').revision
    return { row, sample, target, grant }
  }
  private current(actor: Actor, caseId: string, job: string, version: number) {
    const { row, sample, target, grant } = this.authorized(actor, caseId, job)
    const run = found(this.#governanceStore.qualityRunForVersion({ tenantId: actor.tenant, caseId, version }))
    if (
      run.operator !== actor.actor ||
      run.target_job_id !== job ||
      run.target_attempt_id !== target.attemptId ||
      run.sample_ref !== row.sample_ref ||
      run.rule !== sample.rule ||
      run.release_digest !== target.digest ||
      run.environment_id !== target.environmentId ||
      run.environment_rev !== target.environmentRevision ||
      run.model_id !== target.model.id ||
      run.model_ver !== target.model.version ||
      run.grant_rev !== grant ||
      target.version !== version
    )
      throw Failure.mismatch()
    return { run, sample, target }
  }
  async run(actor: Actor, input: Json) {
    shape(input, 'requestId', 'caseId', 'targetJobId', 'expectedRevision')
    const caseId = id(input, 'caseId'),
      job = id(input, 'targetJobId'),
      tenant = actor.tenant
    const { version } = this.access.command(actor, 'quality.run', input, () => {
      const { row, sample, target, grant } = this.authorized(actor, caseId, job)
      const revision = positive(input, 'expectedRevision')
      if (revision !== row.revision || revision >= 103) throw conflict()
      const previous = this.#governanceStore.qualityRunForVersion({
        tenantId: tenant,
        caseId,
        version: target.version,
      })
      if (previous) {
        if (previous.state !== 'pending' || previous.target_job_id !== job) throw conflict()
        return { version: target.version }
      }
      changed(
        this.#governanceStore.qualityPlan({
          tenantId: tenant,
          caseId,
          revision: revision + 1,
          originKey: Database.id(),
          operator: actor.actor,
          sampleRef: requiredColumn(row.sample_ref),
          rule: sample.rule,
          targetJobId: job,
          targetAttemptId: target.attemptId,
          agentId: target.agentId,
          version: target.version,
          releaseDigest: target.digest,
          environmentId: target.environmentId,
          environmentRev: target.environmentRevision,
          modelId: target.model.id,
          modelVer: target.model.version,
          grantRev: grant,
          createdMs: Date.now(),
        }),
      )
      changed(
        this.#governanceStore.qualityRevise({ state: 'sample_created', tenantId: tenant, caseId, revision }),
      )
      return { version: target.version }
    })
    const current = () => this.current(actor, caseId, job, version)
    const { run, sample, target } = this.db.transaction(current)
    const receipt = (state: string) => ({
      caseId,
      revision: run.revision,
      version,
      state,
      sampleId: run.sample_ref,
      promotable: false,
    })
    if (run.state !== 'pending') return receipt(run.state)
    const answer = await this.models.generate(
      actor,
      run.origin_key,
      'quality',
      target.model,
      target.prompt + '\n\n' + sample.question,
      () => {
        current()
      },
    )
    const state = answer.trim() === sample.expected ? 'matched' : 'deviation'
    return this.db.transaction(() => {
      const latest = current().run
      if (latest.state === 'pending')
        changed(
          this.#governanceStore.qualityComplete({
            state,
            finishedMs: Date.now(),
            tenantId: tenant,
            caseId,
            revision: run.revision,
          }),
        )
      else if (latest.state !== state) throw Failure.mismatch()
      return receipt(state)
    })
  }
}
