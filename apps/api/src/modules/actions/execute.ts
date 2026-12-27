import { actionsQueries } from './repository.generated.ts'
import type { Workspace } from '../../infrastructure/storage/workspace.ts'
import type { Action } from '@mira/domain/types'
import type { Service } from '@mira/contracts/mcp'
import { allow, text } from '@mira/runner/guards'
import { bindTool } from '../mcp/public.ts'
import { isLibrary } from '@mira/domain/knowledge'
import { requireEmptyLibrary, requireLibraryAdmin, changeKnowledge } from '../knowledge/public.ts'
import { consumeSkillDraft, consumeReceipt, storeSkillFiles } from '../skills/public.ts'
import { refreshAssignments } from '../../domain/agent-releases.ts'
import { leaveNotices } from '../inbox/public.ts'
import { memberDeparted } from '../retention/public.ts'
import { beginImpact } from '../governance/public.ts'
import { editCatalog, withdrawSkill } from '../catalog/public.ts'
import { changeConnection } from '../egress/public.ts'
import { createTeam, joinTeam, manageInvitations } from '../teams/public.ts'
import { rateRun } from '../quality/public.ts'
import { change } from './change.ts'

// Entry point for Web actions and local callers. The caller owns the transaction.
// Always reload the current membership after any asynchronous network discovery.
export function executeAction(
  store: Workspace,
  user: string,
  input: Action,
  discovered?: Service,
  login?: string,
) {
  const { op } = input
  const { name } = store.account(user)
  if (op === 'team.create') return createTeam(store, user, name, input)
  if (op === 'team.join') return joinTeam(store, user, name, input.code)
  const { team, me } = store.space(user, input.team)
  refreshAssignments(team)
  if (op === 'invite' || op === 'invites.cancel') return manageInvitations(store, team, me, name, input)
  if (op.startsWith('connector.')) {
    allow(me.role === 'owner' && store.registry.operator(user), '仅部署管理员可以登记连接')
    return changeConnection(store, team, user, name, input)
  }
  if (op.startsWith('kb.')) return changeKnowledge(store, team, me, user, name, input, login)
  if (discovered && isLibrary(discovered)) requireEmptyLibrary(store, user)
  if (op === 'service.update' && team.services.some((s) => s.id === input.id && isLibrary(s)))
    requireLibraryAdmin(store, team, user, input.id)
  if (op.startsWith('catalog.')) {
    const result = editCatalog(store, team, me, input, change, discovered)
    store.write(team)
    return result
  }
  if (op === 'service.define') allow(me.role === 'owner')
  const apiBinding =
    op === 'service.define'
      ? bindTool(team, store.registry.get(team.id, text(input.source)), input)
      : undefined
  if (op === 'service.update' && input.enabled) {
    const s = team.services.find((s) => s.id === input.id)
    if (s?.api)
      allow(store.registry.get(team.id, s.source)?.at === s.api.sourceAt, '连接已改变，请先重新核对工具定义')
  }
  if (op === 'skill.save' && input.draftId !== undefined) consumeSkillDraft(store, team, me, input)
  const origin = consumeReceipt(store, team, user, input)
  if (op === 'rating') return rateRun(store, user, team.id, input)
  // Evidence must not disappear when other people run more than the overview limit.
  const proofId =
    op === 'review.decide'
      ? team.reviews?.find((r) => r.id === input.id)?.agent
      : ['agent.publish', 'agent.review', 'agent.rollback'].includes(op)
        ? input.id
        : undefined
  const runs = proofId ? store.draftRuns(team.id, text(proofId)) : []
  const finish = beginImpact(store, user, team, input)
  const leaving = op === 'member.remove' ? team.members.find((m) => m.id === input.id) : undefined
  const wasShared =
    (op === 'skill.save' || op === 'skill.toggle') &&
    team.skills.some((s) => s.id === input.id && s.scope === 'team')
  const { event, result } = change(
    { team, me, providers: store.providers(team.id), runs, discovered, origin, apiBinding },
    input,
  )
  if (op === 'skill.save' && result) storeSkillFiles(store, team, result, input)
  if (wasShared && !team.skills.some((s) => s.id === input.id && s.enabled && s.scope === 'team'))
    withdrawSkill(store, team, input.id, me.name)
  if (op === 'team.transfer') actionsQueries(store.db).removeInvitesByTeam({ team: team.id })
  store.write(team)
  finish()
  if (leaving) {
    leaveNotices(store, team.id, leaving.id)
    memberDeparted(store, team.id, leaving.id, leaving)
  }
  store.audit(team.id, event)
  return result
}
