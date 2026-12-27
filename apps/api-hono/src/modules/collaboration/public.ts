import type { Db03Access } from '../access/public.ts'
import { plain } from '../content/public.ts'
import {
  Failure,
  asObject,
  bool,
  changed,
  choice,
  conflict,
  hash,
  id,
  list,
  positive,
  shape,
  space,
  type Database,
  type Db03Actor,
  type Json,
  type Routes,
  type Row,
} from '../core/public.ts'
import type { Db03Jobs } from '../jobs/public.ts'
import type { Db03Model } from '../model/public.ts'
import { fields, type Db03Deployments, type Db03Agents, type Selection } from '../release/public.ts'
import type { Db03Runtime } from '../runtime/public.ts'
import { ChildRuns } from './children.ts'

const edges = (config: Json) =>
  'collaborators' in config ? list(config, 'collaborators', 2).map(asObject) : []

const projection = (edge: Json) => (edge.inventory === true ? 'text,inventory' : 'text')
const lookup = (config: Json) => Array.isArray(config.tools) && config.tools.includes('stock_lookup')
export const savedReview = '协作进度已保存'

export class Db03Collaboration {
  static readonly ROUTES: Routes = { 'agents/collab': ['list', 'read'] }
  private readonly db: Database
  private readonly access: Db03Access
  private readonly deployments: Db03Deployments
  private readonly agents: Db03Agents
  private readonly jobs: Db03Jobs
  private readonly models: Db03Model
  private readonly runs: ChildRuns
  constructor(
    db: Database,
    access: Db03Access,
    deployments: Db03Deployments,
    agents: Db03Agents,
    jobs: Db03Jobs,
    models: Db03Model,
    runtime: Db03Runtime,
  ) {
    this.db = db
    this.access = access
    this.deployments = deployments
    this.agents = agents
    this.jobs = jobs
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
        return { items: this.deployments.visible(a, null, 'delegate').map((v) => v.summary()) }
      }
      shape(input, 'jobId')
      const job = id(input, 'jobId')
      this.jobs.requireJob(a, job)
      const parent = this.db.one('collab.parent', a.tenant, job)!
      return {
        parent: {
          amountE8: parent.number('amount_e8'),
          released: parent.number('instances') === parent.number('released'),
        },
        items: this.db.all('collab.items', a.tenant, job).map((row) => ({
          agentId: row.text('target'),
          version: row.number('version'),
          step: row.text('step_id'),
          state: row.text('state'),
          released: row.fields.ended_ms != null,
          amountE8: row.number('amount_e8'),
          ...(row.fields.result_id == null ? {} : { result: this.verdict(a, row) }),
        })),
      }
    })
  }

  pending(t: string, job: string) {
    return !!this.db.one('collab.wait', t, job)
  }
  cancel(t: string, job: string) {
    const row = this.db.one('collab.wait', t, job)
    if (!row) return
    const id = row.text('delegation_id')
    changed(this.db.update('collab.change', 'aborted', t, id, 'waiting'))
    changed(this.db.update('collab.receipt', t, id, 1, 'aborted', null, null, null, Date.now()))
  }

  private target(a: Db03Actor, edge: Json, continuing: boolean) {
    const child = this.deployments.current(a, id(edge, 'basisId'), 'delegate', continuing)
    if (
      child.agent !== id(edge, 'agentId') ||
      child.version !== positive(edge, 'version') ||
      !fields(child.basis).has('text')
    )
      throw Failure.forbidden()
    if (
      edge.inventory === true &&
      (!lookup(child.config) || !fields(child.basis).has('inventory') || !fields(child.basis).has('tools'))
    )
      throw Failure.forbidden()
    return child
  }

  validate(a: Db03Actor, agent: string, config: Json, version: number, continuing: boolean) {
    const path = new Set<string>(),
      stamps: string[] = []
    const walk = (name: string, current: Json, revision: number) => {
      if (path.has(name)) throw new Failure(409, 'COLLABORATION_CYCLE')
      path.add(name)
      const children = edges(current)
      if (path.size > 2 && children.length) throw new Failure(409, 'COLLABORATION_LIMIT')
      const links = revision ? this.db.all('collab.links', a.tenant, name, revision) : []
      if (revision && links.length !== children.length) throw Failure.forbidden()
      for (const [index, edge] of children.entries()) {
        if (path.has(id(edge, 'agentId'))) throw new Failure(409, 'COLLABORATION_CYCLE')
        if (stamps.length >= 4) throw new Failure(409, 'COLLABORATION_LIMIT')
        if (edge.inventory === true && !lookup(current)) throw Failure.forbidden()
        const child = this.target(a, edge, continuing)
        if (edges(child.config).length && !fields(child.basis).has('delegate')) throw Failure.forbidden()
        if (revision) {
          const link = links[index]!
          if (
            child.agent !== link.text('other_agent') ||
            child.id !== link.text('basis_id') ||
            child.version !== link.number('other_version') ||
            link.number('grant_rev') !== child.basis.number('grant_rev') ||
            bool(edge, 'required') !== (link.number('mandatory') === 1) ||
            link.text('fields') !== projection(edge)
          )
            throw Failure.forbidden()
        }
        stamps.push(hash(child.id, child.release.text('digest'), child.basis.text('digest')))
        walk(child.agent, child.config, child.version)
      }
      path.delete(name)
    }
    walk(agent, config, version)
    return hash(...stamps)
  }

  freeze(a: Db03Actor, agent: string, version: number, config: Json) {
    for (const [index, edge] of edges(config).entries()) {
      const child = this.target(a, edge, false)
      changed(
        this.db.update(
          'collab.link',
          a.tenant,
          agent,
          version,
          index + 1,
          child.agent,
          child.version,
          child.id,
          child.basis.number('grant_rev'),
          bool(edge, 'required') ? 1 : 0,
          projection(edge),
        ),
      )
    }
  }

  private verdict(a: Db03Actor, row: Row) {
    return choice(
      this.access.content(a, 'verdict', row.text('result_id')),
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
    const parent = this.db.transaction(() => this.runs.root(a.tenant, execution).text('run_id'))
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
    for (const [index, edge] of edges(current.config).entries()) {
      const step = path + '-' + (index + 1)
      const pause =
        wait === 'input' ? 'input' : wait === 'stock_lookup' && edge.inventory === true ? 'tool' : null
      const check = this.db.transaction(() => {
        const root = this.runs.root(a.tenant, execution)
        if (this.jobs.requireJob(a, job).text('state') !== 'running') throw conflict()
        const prior = this.db.one('collab.previous', a.tenant, job, step, 1)
        const child = this.target(a, edge, !!prior)
        const original = this.db.all('job.inputs', a.tenant, job)[0]!.text('digest')
        const digest = hash(a.actor, child.id, child.release.text('digest'), step, original)
        if (prior) {
          if (digest !== prior.text('request_hash')) throw new Failure(409, 'SUBMISSION_CONFLICT')
          if (prior.text('state') === 'done') return this.verdict(a, prior)
          if (prior.text('state') !== 'waiting') throw new Failure(409, 'REVIEW_BLOCKED')
          if (pause) return savedReview
        }
        const run = this.runs.start(a, child, root, job, parent, step, digest, prior?.text('delegation_id'))
        if (pause) this.runs.pause(a.tenant, run.id, pause, child.basis.number('expires_ms'))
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
      if (this.jobs.requireJob(a, job).text('state') !== 'running') throw conflict()
    }
    try {
      let reviews = await this.reviewSteps(a, child, execution, job, check.run, step, question)
      if (receipt !== null) reviews += '\n获准的库存只读回执\n' + plain(receipt, 4096)
      const instructions = db.transaction(() =>
        this.agents.instructions(a, space(child.executor), child.config),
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
