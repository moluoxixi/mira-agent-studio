import { assetFor } from '../files/public.ts'
import { documentExportDenied } from '../governance/public.ts'
import { allow, check, required, text } from '@mira/runner/guards'
import { reviewSource } from './source-change.ts'
import { libraryAudience } from './platform-library.ts'
import { searchLibrary } from './knowledge.ts'
import { indexCopy } from './index-copies.ts'
import { browseRemote } from './remote-documents.ts'
import { switchIndex } from './knowledge-index.ts'
import { policyDocApi } from './policy-doc.ts'
import { Controller, Inject } from '@nestjs/common'
import { Call, ApiPost } from '../../http/routes.ts'
import type { MemberCall } from '../../http/types.ts'
import { Store } from '../../infrastructure/storage/store.ts'

@Controller('api')
export class KnowledgeController {
  @Inject(Store) private readonly store!: Store
  @ApiPost('policyDoc')
  policyDoc(@Call() { user, input }: MemberCall) {
    check(!this.store.enterprise, '企业知识库的文档由原系统维护。', 409)
    return policyDocApi(this.store, user, input)
  }

  @ApiPost('knowledge')
  async knowledge(@Call() { user, input, login, ticket, signal: connection }: MemberCall) {
    check(!this.store.enterprise, '请通过企业知识库检索。', 409)
    const { team, me } = this.store.space(user, input.team)
    const actor = this.store.identity(user, team.id, undefined, login)
    const signal = AbortSignal.any([connection, AbortSignal.timeout(20000)])
    if (input.op === 'sourceReview') return reviewSource(this.store, team, user, input.id)
    if (input.op === 'audience') return libraryAudience(this.store, team, user, input.id)
    if (['stage', 'unstage', 'inspectIndex'].includes(input.op))
      return (
        (await indexCopy(this.store, user, input, signal, () =>
          allow(this.store.session(ticket) === user),
        )) ?? { removed: true }
      )
    if (input.op === 'remoteList' || input.op === 'remoteDocument')
      return browseRemote(this.store, user, input, signal, () => allow(this.store.session(ticket) === user))
    if (input.op === 'switch') {
      const result = await switchIndex(this.store, user, input, () =>
        allow(this.store.session(ticket) === user),
      )
      return result
    }
    if (input.op === 'read') {
      const result = this.store.knowledge.read(team, me, input)
      if (
        this.store.control?.info().objects &&
        input.v &&
        assetFor(this.store.db, team.id, user, 'document', input.doc, input.id, input.v)
      )
        return {
          ...result,
          original: true,
          originalDenied: documentExportDenied(this.store, team, user) || undefined,
        }
      return result
    }
    check(input.op === 'search')
    const service = required(team.services.find((s) => s.id === input.id))
    return searchLibrary(
      this.store,
      team,
      service,
      actor,
      [me.id],
      text(input.question, 5000),
      signal,
      true,
      {
        check: () => allow(this.store.session(ticket) === user, '登录已失效，请重新登录'),
      },
    )
  }
}
