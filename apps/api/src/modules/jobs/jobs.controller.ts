import { allow } from '@mira/runner/guards'
import { requestCheck } from './terminal-notices.ts'
import { Controller, Inject } from '@nestjs/common'
import { Call, ApiPost } from '../../http/routes.ts'
import type { MemberCall } from '../../http/types.ts'
import { Store } from '../../infrastructure/storage/store.ts'
import { Jobs } from './jobs.ts'

@Controller('api')
export class JobsController {
  @Inject(Store) private readonly store!: Store
  @Inject(Jobs) private readonly jobs!: Jobs
  @ApiPost('jobs')
  async manageJobs(@Call() { user, input, login, signal, ticket }: MemberCall) {
    if (this.store.enterprise && ['approve', 'reject', 'inspect', 'task', 'list'].includes(input.op)) {
      await this.jobs.prepareReview(user, input, signal)
      allow(this.store.session(ticket) === user, '登录已失效，请重新登录。')
    }
    if (input.op === 'checkDelivery') {
      const item = this.jobs.read(user, input.team, input.id)
      requestCheck(this.store, this.jobs.read.bind(this.jobs), item, input.receipt)
      return { ok: true }
    }
    if (input.op === 'list') return this.jobs.list(user, input)
    if (input.op === 'inspect') return this.jobs.inspect(user, input)
    if (input.op === 'task') return this.jobs.task(user, input)
    if (input.op === 'export') return this.jobs.exportContent(user, input)
    if (input.op === 'artifact') return this.jobs.artifact(user, input)
    if (input.op === 'send') return this.jobs.start(user, input, undefined, login)
    return this.jobs.update(user, input, login) ?? { ok: true }
  }
}
