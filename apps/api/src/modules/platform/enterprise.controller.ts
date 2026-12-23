import { Controller, Inject, Req } from '@nestjs/common'
import { allow, check } from '@mira/runner/guards'
import { searchLibrary } from '../knowledge/public.ts'
import { Store } from '../../infrastructure/storage/store.ts'
import { Call, ApiPost } from '../../http/routes.ts'
import type { ApiRequest, MemberCall } from '../../http/types.ts'

@Controller('api')
export class EnterpriseController {
  @Inject(Store) private readonly store!: Store

  @ApiPost('enterprise')
  async request(@Call() { user, input, ticket, signal }: MemberCall, @Req() req: ApiRequest) {
    const { enterprise } = this.store
    check(enterprise, '尚未配置企业服务。', 503)
    const { team, scope, route, body } = input
    check(
      Object.keys(input).length === 4 &&
        typeof team === 'string' &&
        typeof route === 'string' &&
        typeof scope === 'string' &&
        body &&
        typeof body === 'object' &&
        !Array.isArray(body),
    )
    check(req.headers['x-mira-user'] === user, '登录已变更，请重新登录。', 409)
    const current = () => {
      allow(this.store.session(ticket) === user && this.store.account(user).login, '请重新登录后重试。')
      const active = this.store.space(user, team)
      allow(active.team.id === team && !active.me.digital)
      return active.me.role === 'owner'
    }
    if (route === 'knowledge/search') {
      check(
        Object.keys(body).length === 2 &&
          typeof body.query === 'string' &&
          body.query.trim() &&
          [...body.query].length <= 5000 &&
          Number.isSafeInteger(body.expectedRevision),
      )
      current()
      const view = enterprise.view(team, user)
      check(view.enabled && view.scope === scope, '工作空间已变化，请刷新后重试。', 409)
      const service = enterprise.service(team, user)
      allow(service, '企业知识库不可用或当前账号没有检索权限。')
      check(service.at === body.expectedRevision, '知识库已变更，请刷新后重试。', 409)
      let items: unknown[] | undefined
      await searchLibrary(
        this.store,
        this.store.space(user, team).team,
        service,
        { user, team },
        [user],
        body.query.trim(),
        signal,
        true,
        {
          check: current,
          references: (refs) => {
            items = refs
          },
        },
      )
      current()
      check(items, '知识库未返回可核对的引用。', 502)
      return { items }
    }
    return enterprise.call(team, user, scope, route, body, signal, current)
  }
}
