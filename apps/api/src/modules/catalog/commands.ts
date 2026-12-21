import { last, type Action } from '@mira/domain/types'
import { allow, check, required, text, uid } from '@mira/runner/guards'
import type { WorkspaceCommand } from '../../domain/change.ts'
export function changePrompt({ team, me, now, owner, audit }: WorkspaceCommand, input: Action) {
  const { op, id } = input
  const p = id ? required(team.prompts?.find((p) => p.id === id)) : undefined
  if (p) {
    allow(p.owner === me.id || (p.scope === 'team' && owner))
    check(input.v === last(p.versions).v, '提示词已有新版本，请刷新', 409)
  }
  if (op === 'prompt.delete') {
    const item = required(p)
    team.prompts = team.prompts?.filter((x) => x.id !== item.id)
    return audit('删除提示词模板', item.scope === 'team' ? item.name : '个人模板')
  }
  const name = text(input.name, 40),
    scope = input.scope === 'team' ? 'team' : 'personal'
  const v = { v: (p?.versions.length || 0) + 1, at: now, by: me.name, body: text(input.body, 6000) }
  const pid = p?.id || uid()
  team.prompts ??= []
  if (p) {
    check(p.scope !== 'team' || scope === 'team', '团队模板不能直接设为个人模板')
    p.versions.push(v)
    p.scope = scope
    p.name = name
  } else team.prompts.unshift({ id: pid, name, owner: me.id, scope, versions: [v] })
  return audit('保存角色提示词', scope === 'team' ? name : '个人模板', 'v' + v.v, pid)
}
