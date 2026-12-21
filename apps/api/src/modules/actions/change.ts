import { permitted } from '../identity/public.ts'
import type { Action, Audit } from '@mira/domain/types'
import { allow } from '@mira/runner/guards'
import { setQuota } from '../billing/public.ts'
import { changeTeam } from '../teams/public.ts'
import type { Change, WorkspaceCommand } from '../../domain/change.ts'
import { changeAgent } from '../agents/public.ts'
import { changeService } from '../mcp/public.ts'
import { applySkill } from '../skills/public.ts'
import { changeModels } from '../models/public.ts'
import { changePrompt } from '../catalog/public.ts'
// Permission and audit context are created once, inside the caller's transaction.
// Review decisions can enter the same publish path with their original proof.
export function change(context: Change, input: Action) {
  const { team, me, providers } = context
  const { op } = input
  const now = Date.now()
  const owner = permitted(me, team.id, 'workspace', 'administer'),
    publisher = permitted(me, team.id, 'agent', 'publish')
  const audit = (action: string, target: string, detail = '', result?: string) => {
    const event: Audit = { at: now, by: me.name, action, target, detail }
    return { event, result }
  }
  allow(permitted(me, team.id, 'workspace', 'edit'))
  const command: WorkspaceCommand = { ...context, now, owner, publisher, audit }
  if (op.startsWith('agent.') || op === 'review.decide') return changeAgent(command, input)
  if (op === 'prompt.save' || op === 'prompt.delete') return changePrompt(command, input)
  if (op === 'skill.save' || op === 'skill.toggle') return applySkill(command, input)
  allow(owner, '仅管理员可以执行此操作')
  if (op.startsWith('service.')) return changeService(command, input)
  if (op === 'model.update') return changeModels(command, input)
  if (op === 'quota.save' || op === 'quota.remove')
    return audit(op === 'quota.save' ? '设置运行配额' : '移除运行配额', setQuota(team, providers, input))
  return changeTeam(command, input)
}
