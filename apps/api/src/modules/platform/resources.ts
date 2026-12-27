import { platformQueries } from './repository.generated.ts'
import type { Workspace } from '../../infrastructure/storage/workspace.ts'
import { parse } from '../../infrastructure/storage/row.ts'
import type { Action, Space } from '@mira/domain/types'
import type { PlatformInfo, PlatformTeam } from '@mira/domain/web'
import { allow, check, text, required } from '@mira/runner/guards'
import { number } from '../../domain/core.ts'
import { targets } from '../connections/public.ts'
import { changeConnection } from '../egress/public.ts'

// The operations view is deliberately separate from member state. Deployment
// privileges do not allow reading drafts, documents, logs, or conversations.
export function platform(store: Workspace, user: string, input: Action) {
  allow(store.registry.operator(user), '仅部署管理员可管理团队资源')
  const actor = store.account(user)
  const op = text(input.op)
  if (op === 'list') {
    const teams: PlatformTeam[] = platformQueries(store.db)
      .listSpacesBody({})
      .map((row) => {
        const t = parse<Space>(row)
        return {
          id: t.id,
          name: t.name,
          members: t.members.length,
          agents: t.agents.length,
          live: t.agents.filter((a) => a.live != null).length,
          connections: store.registry.list(t.id).length,
          today: store.today(t.id),
          budget: t.budget,
          ceiling: t.ceiling || 0,
        }
      })
    const accounts = Number(platformQueries(store.db).getAccountsN({})?.n)
    const pending = Number(platformQueries(store.db).getJobsNByStatus({})?.n)
    const active = Number(platformQueries(store.db).getJobsNByStatusForPlatform({})?.n)
    const local = store.providers(teams[0]?.id || '').some((p) => p.provider === 'local' && p.ready)
    return {
      teams,
      accounts,
      pending,
      active,
      local,
      oidc: !!(process.env.MIRA_OIDC_ISSUER && process.env.MIRA_OIDC_CLIENT_ID),
      broker: !!targets().length,
    } satisfies PlatformInfo
  }
  const id = text(input.team)
  const team = parse<Space>(required(platformQueries(store.db).getSpacesBodyById({ id }), '找不到目标团队'))
  if (op === 'connections')
    return {
      connections: store.registry.list(team.id),
      targets: targets(),
      name: team.name,
      defaultModel: team.defaultModel,
    }
  return store.atomic(() => {
    if (op === 'ceiling') {
      check((team.ceiling || 0) === input.previous, '平台上限已变化，请刷新后重试', 409)
      team.ceiling = number(input.ceiling, 10000, 0)
      team.directory = store.registry.directory(team.id)
      store.write(team)
      store.audit(id, {
        at: Date.now(),
        by: actor.name,
        action: '分配平台额度',
        target: team.name,
        detail: team.ceiling ? '每日最多 ' + team.ceiling + ' 次' : '取消平台上限',
      })
      return { ok: true }
    }
    check(op.startsWith('connector.'), '无效的平台操作')
    return { result: changeConnection(store, team, user, actor.name, input) }
  })
}
