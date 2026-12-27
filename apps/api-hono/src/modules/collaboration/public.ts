import type { Views } from '../core/public.ts'
import type { Db03Access } from '../access/public.ts'
import { plain } from '../content/public.ts'
import {
  requiredColumn,
  Failure,
  bool,
  changed,
  choice,
  conflict,
  hash,
  id,
  shape,
  space,
  type Database,
  type Db03Actor,
  type Json,
  type Routes,
} from '../core/public.ts'
import type { Db03Model } from '../model/public.ts'
import type { Collaborators, AgentContent, Selection } from '../release/public.ts'
import type { Db03Runtime } from '../runtime/public.ts'
import { ChildRuns } from './children.ts'

type RequireJob = (a: Db03Actor, job: string) => Views['JobGetView']

export const savedReview = '协作进度已保存'

export class Db03Collaboration {
  static readonly ROUTES: Routes = { 'agents/collab': ['list', 'read'] }
  private readonly db: Database
  private readonly access: Db03Access
  private readonly collaborators: Collaborators
  private readonly assets: AgentContent
  private readonly requireJob: RequireJob
  private readonly models: Db03Model
  private readonly runs: ChildRuns
  constructor(
    db: Database,
    access: Db03Access,
    collaborators: Collaborators,
    assets: AgentContent,
    requireJob: RequireJob,
    models: Db03Model,
    runtime: Db03Runtime,
  ) {
    this.db = db
    this.access = access
    this.collaborators = collaborators
    this.assets = assets
    this.requireJob = requireJob
    this.models = models
    this.runs = new ChildRuns(db, access, runtime)
  }
  tick() {
    this.runs.tick()
  }

  handle(a: Db03Actor, operation: string, input: Json) {
    return this.db.transaction(() => {
      this.access.require(a, operation)
      if (operation === 'agents.collab.list') {
        shape(input)
        return { items: this.collaborators.visible(a) }
      }
      shape(input, 'jobId')
      const job = id(input, 'jobId')
      this.requireJob(a, job)
      const parent = this.db.collaboration.collabParent({ tenantId: a.tenant, jobId: job })!
      return {
        parent: {
          amountE8: parent.amount_e8,
          released: parent.instances === parent.released,
        },
        items: this.db.collaboration.collabItems({ tenantId: a.tenant, jobId: job }).map((row) => ({
          agentId: row.target,
          version: row.version,
          step: row.step_id,
          state: row.state,
          released: row.ended_ms != null,
          amountE8: row.amount_e8,
          ...(row.result_id == null ? {} : { result: this.verdict(a, row) }),
        })),
      }
    })
  }

  pending(t: string, job: string) {
    return !!this.db.collaboration.collabWait({ tenantId: t, jobId: job })
  }
  cancel(t: string, job: string) {
    const row = this.db.collaboration.collabWait({ tenantId: t, jobId: job })
    if (!row) return
    const id = row.delegation_id
    changed(
      this.db.collaboration.collabChange({
        state: 'aborted',
        tenantId: t,
        delegationId: id,
        previousState: 'waiting',
      }),
    )
    changed(
      this.db.collaboration.collabReceipt({
        tenantId: t,
        delegationId: id,
        revision: 1,
        state: 'aborted',
        resultId: null,
        remoteTask: null,
        contextId: null,
        receivedMs: Date.now(),
      }),
    )
  }

  private verdict(a: Db03Actor, row: Views['CollabItemsView'] | Views['CollabPreviousView']) {
    return choice(
      this.access.content(a, 'verdict', requiredColumn(row.result_id)),
      'result',
      '通过',
      '不通过',
      '无法核实',
    )
  }

  async review(
    a: Db03Actor,
    selected: Selection,
    execution: string,
    job: string,
    question: string,
    wait: string | null,
    receipt: string | null,
  ) {
    const parent = this.db.transaction(() => this.runs.root(a.tenant, execution).run_id)
    return this.reviewSteps(
      a,
      selected,
      execution,
      job,
      parent,
      'review',
      plain(question, 6000),
      wait,
      receipt,
    )
  }

  // 被授权的库存回执只进入本级复核。上级仅接收约定结论。
  private async reviewSteps(
    a: Db03Actor,
    current: Selection,
    execution: string,
    job: string,
    parent: string,
    path: string,
    question: string,
    wait: string | null = null,
    receipt: string | null = null,
  ): Promise<string> {
    let approved = ''
    for (const [index, edge] of this.collaborators.edges(current.config).entries()) {
      const step = path + '-' + (index + 1)
      const pause =
        wait === 'input' ? 'input' : wait === 'stock_lookup' && edge.inventory === true ? 'tool' : null
      const check = this.db.transaction(() => {
        const root = this.runs.root(a.tenant, execution)
        if (this.requireJob(a, job).state !== 'running') throw conflict()
        const prior = this.db.collaboration.collabPrevious({
          tenantId: a.tenant,
          jobId: job,
          stepId: step,
          ordinal: 1,
        })
        const child = this.collaborators.target(a, edge, !!prior)
        const original = this.db.jobs.jobInputs({ tenantId: a.tenant, jobId: job })[0].digest
        const digest = hash(a.actor, child.id, child.release.digest, step, original)
        if (prior) {
          if (digest !== prior.request_hash) throw new Failure(409, 'SUBMISSION_CONFLICT')
          if (prior.state === 'done') return this.verdict(a, prior)
          if (prior.state !== 'waiting') throw new Failure(409, 'REVIEW_BLOCKED')
          if (pause) return savedReview
        }
        const run = this.runs.start(a, child, root, job, parent, step, digest, prior?.delegation_id)
        if (pause) this.runs.pause(a.tenant, run.id, pause, child.basis.expires_ms)
        return { child, ...run }
      })
      if (pause) return savedReview
      const result =
        typeof check === 'string'
          ? check
          : await this.run(a, check, execution, job, step, question, edge.inventory === true ? receipt : null)
      if (bool(edge, 'required') && result !== '通过') throw new Failure(409, 'REVIEW_BLOCKED')
      approved += '\n复核 ' + (index + 1) + '：' + result
    }
    return wait ? savedReview : approved
  }

  private async run(
    a: Db03Actor,
    check: { child: Selection; id: string; run: string },
    execution: string,
    job: string,
    step: string,
    question: string,
    receipt: string | null,
  ) {
    const { child } = check,
      { db, runs, access } = this
    const recheck = () => {
      runs.root(a.tenant, execution)
      runs.live(a.tenant, check.id)
      access.require(a, 'models.use')
      if (this.requireJob(a, job).state !== 'running') throw conflict()
    }
    try {
      let reviews = await this.reviewSteps(a, child, execution, job, check.run, step, question)
      if (receipt !== null) reviews += '\n获准的库存只读回执\n' + plain(receipt, 4096)
      const instructions = db.transaction(() =>
        this.assets.instructions(a, space(child.executor), child.config),
      )
      const answer = (
        await this.models.generate(
          a,
          'delegate-' + check.id,
          'chat',
          { ...child.model, jobId: job },
          instructions + '\n仅返回通过、不通过或无法核实。\n' + question + reviews,
          recheck,
          null,
          a,
        )
      ).trim()
      const conclusion = answer === '通过' || answer === '不通过' ? answer : '无法核实'
      db.transaction(() => {
        recheck()
        runs.finish(a.tenant, check.id, conclusion)
      })
      return conclusion
    } catch (error) {
      db.transaction(() => runs.finish(a.tenant, check.id, null))
      throw error
    }
  }
}
