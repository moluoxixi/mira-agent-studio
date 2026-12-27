import { Failure, type Database, type Db03Actor, type Json, type Row } from '../core/public.ts'
import type { Db03Access } from '../access/public.ts'
import type { Db03Budget } from '../budget/public.ts'
import type { Db03Model } from '../model/public.ts'
import type { Db03Jobs } from '../jobs/public.ts'
import { Retest } from './retest.ts'
import { Recovery } from './recovery.ts'
import { Quality } from './quality.ts'
import { GovernanceLog } from './log.ts'
import { Trace } from './trace.ts'
import { Reminders } from './reminders.ts'

export type GovernanceJobs = {
  quality: Db03Jobs['quality']
  requireJob(actor: Db03Actor, id: string): Row
  answer(actor: Db03Actor, id: string): Json
  material(actor: Db03Actor, id: string): Json
}

export class Db03Governance {
  static readonly ROUTES = {
    log: ['read', 'export', 'exportReceipt'],
    quality: ['submit', 'list', 'review', 'retest', 'history', 'run'],
    verification: ['start', 'progress', 'resume', 'correct', 'batches'],
    governance: ['scan', 'list', 'inspect', 'assign', 'resolve', 'export', 'search', 'trace', 'traceExport'],
    notices: ['list', 'open', 'route', 'consent', 'send', 'receipt', 'settings', 'tasks'],
    recovery: ['status', 'policy', 'hold', 'release', 'preview', 'cleanup'],
  }
  private readonly recovery: Recovery
  private readonly quality: Quality
  private readonly retest: Retest
  private readonly log: GovernanceLog
  private readonly trace: Trace
  private readonly reminders: Reminders
  constructor(db: Database, access: Db03Access, budget: Db03Budget, models: Db03Model, jobs: GovernanceJobs) {
    if (!budget || !models || !jobs) throw Failure.invalid()
    this.recovery = new Recovery(db, access)
    this.quality = new Quality(db, access, jobs)
    this.retest = new Retest(db, access, models, jobs)
    this.log = new GovernanceLog(db, access, jobs)
    this.trace = new Trace(db, access, jobs)
    this.reminders = new Reminders(db, access)
  }
  tick() {
    this.recovery.tick()
  }
  async handle(actor: Db03Actor, op: string, input: Json) {
    if (op.startsWith('notices.') && Object.hasOwn(input, 'channel'))
      return this.reminders.handle(actor, op, input)
    if (['governance.search', 'governance.trace', 'governance.traceExport', 'notices.tasks'].includes(op))
      return this.trace.handle(actor, op, input)
    if (op === 'quality.run') return this.retest.run(actor, input)
    if (op === 'quality.history') return this.retest.history(actor, input)
    if (op.startsWith('recovery.')) return this.recovery.handle(actor, op, input)
    if (op.startsWith('quality.') || op.startsWith('verification.'))
      return this.quality.handle(actor, op, input)
    const result = this.log.handle(actor, op, input)
    if (op === 'governance.scan' || (op === 'notices.list' && !Object.hasOwn(input, 'after')))
      await this.reminders.flush(actor)
    return result
  }
}
