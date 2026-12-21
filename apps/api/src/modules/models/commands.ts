import type { Action } from '@mira/domain/types'
import { check, ids } from '../../domain/core.ts'
import type { WorkspaceCommand } from '../../domain/change.ts'
export function changeModels({ team, providers, audit }: WorkspaceCommand, input: Action) {
  if (input.previous !== undefined) {
    check(
      input.previous?.defaultModel === team.defaultModel &&
        Array.isArray(input.previous.models) &&
        JSON.stringify(input.previous.models) === JSON.stringify(team.models),
      '团队模型设置已变化，请重新载入后再保存',
      409,
    )
  }
  const active = ids(input.models)
  check(
    active.includes(input.defaultModel) && active.every((id) => providers.some((m) => m.id === id)),
    '请保留一个默认模型',
  )
  team.models = active
  team.defaultModel = input.defaultModel
  return audit('修改模型配置', team.name, active.length + ' 个模型已启用')
}
