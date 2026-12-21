import { Controller, Inject } from '@nestjs/common'
import { Call, ApiPost } from '../../http/routes.ts'
import type { MemberCall } from '../../http/types.ts'
import { Jobs } from '../jobs/public.ts'

@Controller('api')
export class StaffController {
  @Inject(Jobs) private readonly jobs!: Jobs
  @ApiPost('staff', { impact: true })
  staff(@Call() { user, input, login }: MemberCall) {
    return this.jobs.staff.handle(user, input, login)
  }
}
