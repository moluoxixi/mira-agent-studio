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
  shape,
  type Db03Actor,
  type Json,
  type Row,
} from '../core/public.ts'
import type { Db03Access } from '../access/public.ts'
import type { Db03Model } from '../model/public.ts'
import type { GovernanceJobs } from './governance.ts'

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
  private readonly db: Database
  private readonly access: Db03Access
  private readonly models: Db03Model
  private readonly jobs: GovernanceJobs
  constructor(db: Database, access: Db03Access, models: Db03Model, jobs: GovernanceJobs) {
    this.db = db
    this.access = access
    this.models = models
    this.jobs = jobs
  }
  private source(actor: Db03Actor, caseId: string) {
    const row = found(this.db.one('quality.evaluation', actor.tenant, caseId))
    const job = row.text('job_id')
    const original = this.jobs.requireJob(actor, job)
    if (
      row.text('actor') !== actor.actor ||
      original.text('state') !== 'succeeded' ||
      original.text('attempt_id') !== row.text('attempt_id') ||
      original.number('version') !== row.number('version') ||
      original.text('basis_id') !== row.text('basis_id')
    )
      throw Failure.mismatch()
    const feedback = this.access.content(actor, 'quality.feedback', row.text('content_id'))
    if (feedback.answerDigest !== digest(this.jobs.answer(actor, job))) throw Failure.mismatch()
    return row
  }
  private sample(actor: Db03Actor, row: Row) {
    if (row.text('state') !== 'sample_created' || row.fields.sample_ref == null) throw conflict()
    const source = this.access.content(actor, 'quality.synthetic', row.text('sample_ref'))
    const expected = synthetic(source, row.text('category'))
    if (digest(source) !== digest(expected)) throw Failure.mismatch()
    return expected
  }
  history(actor: Db03Actor, input: Json) {
    return this.db.transaction(() => {
      this.access.require(actor, 'quality.history')
      shape(input, 'caseId')
      const caseId = id(input, 'caseId')
      const row = this.source(actor, caseId)
      const result: Json = {
        caseId,
        originalVersion: row.number('version'),
        attemptId: row.text('attempt_id'),
        basisId: row.text('basis_id'),
        state: row.text('state'),
        revision: row.number('revision'),
        score: row.fields.score ?? null,
        decision: row.fields.decision ?? null,
        promotable: false,
        runs: [],
      }
      if (row.fields.sample_ref == null) return result
      const sample = this.sample(actor, row)
      const runs = this.db.all('quality.runs', actor.tenant, caseId).map((run) => {
        const target = this.jobs.requireJob(actor, run.text('target_job_id'))
        if (
          target.text('attempt_id') !== run.text('target_attempt_id') ||
          target.number('version') !== run.number('version')
        )
          throw Failure.mismatch()
        const pending = run.text('state') === 'pending'
        if (pending) this.current(actor, caseId, run.text('target_job_id'), run.number('version'))
        return {
          ...(pending ? { targetJobId: run.text('target_job_id') } : {}),
          version: run.number('version'),
          state: run.text('state'),
          modelId: run.text('model_id'),
          modelVersion: run.number('model_ver'),
          environmentId: run.text('environment_id'),
          environmentRevision: run.number('environment_rev'),
          createdMs: run.number('created_ms'),
        }
      })
      return { ...result, rule: sample.rule, question: sample.question, expected: sample.expected, runs }
    })
  }
  private authorized(actor: Db03Actor, caseId: string, targetJob: string) {
    for (const permission of ['quality.run', 'quality.retest', 'agents.trial', 'models.use'])
      this.access.require(actor, permission)
    const row = this.source(actor, caseId)
    const sample = this.sample(actor, row)
    const target = this.jobs.quality(actor, targetJob)
    if (target.agentId !== row.text('agent_id')) throw Failure.forbidden()
    const grant = this.models.authorize(actor, target.model, 'quality').revision
    return { row, sample, target, grant }
  }
  private current(actor: Db03Actor, caseId: string, job: string, version: number) {
    const { row, sample, target, grant } = this.authorized(actor, caseId, job)
    const run = found(this.db.one('quality.runForVersion', actor.tenant, caseId, version))
    if (
      run.text('operator') !== actor.actor ||
      run.text('target_job_id') !== job ||
      run.text('target_attempt_id') !== target.attemptId ||
      run.text('sample_ref') !== row.text('sample_ref') ||
      run.text('rule') !== sample.rule ||
      run.text('release_digest') !== target.digest ||
      run.text('environment_id') !== target.environmentId ||
      run.number('environment_rev') !== target.environmentRevision ||
      run.text('model_id') !== target.model.id ||
      run.number('model_ver') !== target.model.version ||
      run.number('grant_rev') !== grant ||
      target.version !== version
    )
      throw Failure.mismatch()
    return { run, sample, target }
  }
  async run(actor: Db03Actor, input: Json) {
    shape(input, 'requestId', 'caseId', 'targetJobId', 'expectedRevision')
    const caseId = id(input, 'caseId'),
      job = id(input, 'targetJobId'),
      tenant = actor.tenant
    const { version } = this.access.command(actor, 'quality.run', input, () => {
      const { row, sample, target, grant } = this.authorized(actor, caseId, job)
      const revision = positive(input, 'expectedRevision')
      if (revision !== row.number('revision') || revision >= 103) throw conflict()
      const previous = this.db.one('quality.runForVersion', tenant, caseId, target.version)
      if (previous) {
        if (previous.text('state') !== 'pending' || previous.text('target_job_id') !== job) throw conflict()
        return { version: target.version }
      }
      changed(
        this.db.update(
          'quality.plan',
          tenant,
          caseId,
          revision + 1,
          Database.id(),
          actor.actor,
          row.text('sample_ref'),
          sample.rule,
          job,
          target.attemptId,
          target.agentId,
          target.version,
          target.digest,
          target.environmentId,
          target.environmentRevision,
          target.model.id,
          target.model.version,
          grant,
          Date.now(),
        ),
      )
      changed(this.db.update('quality.revise', 'sample_created', tenant, caseId, revision))
      return { version: target.version }
    })
    const current = () => this.current(actor, caseId, job, version)
    const { run, sample, target } = this.db.transaction(current)
    const receipt = (state: string) => ({
      caseId,
      revision: run.number('revision'),
      version,
      state,
      sampleId: run.text('sample_ref'),
      promotable: false,
    })
    if (run.text('state') !== 'pending') return receipt(run.text('state'))
    const answer = await this.models.generate(
      actor,
      run.text('origin_key'),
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
      if (latest.text('state') === 'pending')
        changed(this.db.update('quality.complete', state, Date.now(), tenant, caseId, run.number('revision')))
      else if (latest.text('state') !== state) throw Failure.mismatch()
      return receipt(state)
    })
  }
}
