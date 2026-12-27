import type { Workspace } from '../../infrastructure/storage/workspace.ts'
import type { Action, Space } from '@mira/domain/types'
import type { Member } from '@mira/contracts/identity'
import { claim } from '../files/public.ts'
import {
  changeShares,
  requireWholeScope,
  requireEmptyLibrary,
  resolveLibraryConflict,
} from './platform-library.ts'
import { externalLibrary, replaceLibrary } from './source-change.ts'
import { allow, check, required } from '@mira/runner/guards'
import { documentRemoved } from '../retention/public.ts'
import { beginImpact } from '../governance/public.ts'
function attachLibrary(store: Workspace, team: Space, me: Member, x: Action) {
  check(team.services.length < 64, '每个团队最多接入 64 项服务')
  const source = externalLibrary(store, team, me, x)
  team.services.unshift(source)
  store.write(team)
  store.audit(team.id, {
    at: Date.now(),
    by: me.name,
    action: '接入平台知识库',
    target: source.name,
    detail: '外部只读 · 初始无人可检索 · 待核对整库范围',
  })
  return source.id
}
// The caller owns the SQLite transaction, including claiming uploads, revocations and the audit.
export function changeKnowledge(
  store: Workspace,
  team: Space,
  me: Member,
  user: string,
  name: string,
  input: Action,
  login?: string,
) {
  check(!store.enterprise, '企业知识库仅允许首次接入和同源维护。', 409)
  const { op } = input
  if (op === 'kb.replace') return replaceLibrary(store, team, me, input)
  if (op === 'kb.resolveConflict') return resolveLibraryConflict(store, team, me, input)
  if (op === 'kb.create' || op === 'kb.attach') requireEmptyLibrary(store, user)
  if (op === 'kb.attach') return attachLibrary(store, team, me, input)
  const library = team.services.find((s) => s.id === input.id)
  allow(
    !library?.homeTeam && !library?.policy?.retired && !library?.conflict,
    '共享资料仅供查阅，请由平台管理员处理',
  )
  const finish = beginImpact(store, user, team, input)
  if (op === 'kb.policy') requireWholeScope(store, team, me, input)
  const { action, target, detail, result } =
    op === 'kb.shares' ? changeShares(store, team, me, input) : store.knowledge.modify(team, me, input)
  if (op === 'kb.save' && input.upload !== undefined) {
    const doc = required(
      team.services.find((s) => s.id === input.id)?.documents?.find((d) => d.id === result),
    )
    claim(store, input.upload, team.id, user, login, 'document', doc.id, input.id, doc.v, {
      name: doc.name,
      text: input.content,
    })
  }
  store.write(team)
  finish()
  if (op === 'kb.remove') documentRemoved(store, team.id, input.id, input.doc)
  store.audit(team.id, { at: Date.now(), by: name, action, target, detail })
  return result
}
