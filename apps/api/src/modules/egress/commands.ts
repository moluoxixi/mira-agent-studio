import type { Workspace } from '../../infrastructure/storage/workspace.ts'
import type { Action, Space } from '@mira/domain/types'
import { uid, check } from '@mira/runner/guards'
import { beginImpact } from '../governance/public.ts'
import { recordModelPrice } from '../billing/public.ts'

// Apply the registry update and dependent grant changes inside the caller’s transaction.
export function changeConnection(
  store: Workspace,
  team: Space,
  actorId: string,
  name: string,
  input: Action,
) {
  const op = input.op
  if (store.enterprise && op === 'connector.save')
    check(
      input.kind !== 'ragflow' && input.kind !== 'knowledge-api',
      '请在「知识库」中维护企业已登记的来源。',
      409,
    )
  const finish = beginImpact(store, actorId, team, input)
  const before = store.registry.list(team.id).find((c) => c.id === input.id)
  const { action, item } = store.registry.change(team.id, input)
  recordModelPrice(
    store,
    team.id,
    actorId,
    before,
    op === 'connector.remove' ? undefined : item,
    input.reason,
  )
  if (item.kind === 'responses' || item.kind === 'chat') {
    team.modelStamps ??= {}
    team.modelStamps[item.id] = item.at
  }
  for (const s of team.services)
    if (s.source === item.id) {
      s.at = Math.max(s.at + 1, Date.now())
      s.connectionRev = (s.connectionRev || 0) + 1
      if (s.api) {
        s.enabled = false
        s.allowed = []
      }
      if ((s.type === 'external' || s.type === 'ragflow') && !s.index) {
        // A new credential or target may point at different content. Previous
        // data-owner attestations must never be carried over to that scope.
        if (before && op === 'connector.save') {
          check(
            JSON.stringify(before.datasets) === JSON.stringify(item.datasets) &&
              !!before.allowIndexing === !!item.allowIndexing,
            '要更换数据集或使用方式，请登记新连接，在知识库确认更换范围',
          )
        }
        const available = s.enabled && s.allowed.length > 0
        s.capabilities = s.capabilities.map((c) => ({ ...c, id: 'search-' + uid() }))
        s.allowed = available ? s.capabilities.map((c) => c.id) : []
        s.grantsRev = {}
        for (const grant of s.policy?.shares || []) store.touch(grant.team)
        s.policy = {
          ...s.policy,
          scope: 'selected',
          grants: [],
          shares: [],
          wholeConfirmed: undefined,
          revision: (s.policy?.revision || 0) + 1,
        }
      }
      if (!item.enabled || op === 'connector.remove') {
        s.allowSkills = false
        s.allowed = []
        s.enabled = false
      }
    }
  team.directory = store.registry.directory(team.id)
  if (op === 'connector.remove' && team.models.includes(item.id)) {
    check(team.defaultModel !== item.id, '请先修改团队默认模型')
    team.models = team.models.filter((m) => m !== item.id)
  }
  store.write(team)
  store.audit(team.id, { at: Date.now(), by: name, action, target: item.name, detail: item.kind })
  finish()
  return item.id
}
