import { allow } from '@mira/runner/guards'
import { isEditor } from '@mira/domain/types'
import { skillDrafts } from './drafts.ts'
import { readSkillFiles } from './package-files.ts'
import { importFromSource } from './skills.ts'
import { skillDistributionApi } from './skill-distribution.ts'
import { Controller, Inject } from '@nestjs/common'
import { Call, ApiPost } from '../../http/routes.ts'
import type { MemberCall } from '../../http/types.ts'
import { Store } from '../../infrastructure/storage/store.ts'

@Controller('api')
export class SkillsController {
  @Inject(Store) private readonly store!: Store
  @ApiPost('import')
  importSource(@Call() { user, input, login }: MemberCall) {
    const { team, me } = this.store.space(user, input.team)
    allow(isEditor(me.role))
    return importFromSource(this.store, team, me, input, login)
  }

  @ApiPost('skillDrafts')
  drafts(@Call() { user, input }: MemberCall) {
    return skillDrafts(this.store, user, input)
  }

  @ApiPost('skillFiles')
  files(@Call() { user, input }: MemberCall) {
    return readSkillFiles(this.store, user, input)
  }

  @ApiPost('skillDistribution')
  skillDistribution(@Call() { user, input }: MemberCall) {
    return skillDistributionApi(this.store, user, input)
  }
}
