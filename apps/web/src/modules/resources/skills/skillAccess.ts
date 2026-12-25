import { skillMatchesAgent, skillRight } from '@mira/domain/skill-access'
import { liveOf, skillVersion } from '@mira/domain/types'
import type { AgentConfig } from '@mira/contracts/agents'
import type { Member } from '@mira/contracts/identity'
import type { Skill, SkillRight } from '@mira/contracts/skills'
import { publish } from '../../../permissions/access'
import { state, team } from '../../../composables/useSession'

export const employeeLabel = (m: Member) => m.name + ' · ' + (m.staffCode || '无工号查看权')

export function canSkill(skill: Skill, right: SkillRight) {
  const me = team.value.members.find((m) => m.id === state.value.me.id)
  return !!me && skillRight(skill, me, right)
}

export function canBind(skill: Skill, agentId?: string) {
  return skill.enabled && canSkill(skill, 'bind') && skillMatchesAgent(skill, agentId)
}

export function skillBindingIssue(config: AgentConfig, agentId?: string) {
  for (const link of config.skills) {
    const s = team.value.skills.find((item) => item.id === link.id)
    if (!s || !canSkill(s, 'bind')) return '有技能未授权绑定，请联系负责人授权或移除绑定'
    if (!skillMatchesAgent(s, agentId)) return '「' + s.name + '」未授权此 Agent，请调整使用范围或移除绑定'
  }
  return ''
}

export type SkillAccess = Pick<Skill, 'scope' | 'agentIds' | 'employeeIds' | 'grants'>
export function scopeLabel(s: SkillAccess) {
  if (s.scope !== 'restricted') return s.scope === 'team' ? '团队共享' : '个人'
  if (!s.agentIds?.length) return '指定工号'
  return s.employeeIds?.length ? '指定 Agent 和工号' : '指定 Agent'
}

export function skillTargets(s: SkillAccess) {
  if (s.scope !== 'restricted') return scopeLabel(s)
  const agents = s.agentIds
    ?.map((id) => team.value.agents.find((a) => a.id === id)?.draft.name || '已移除')
    .join('、')
  const employees = s.employeeIds
    ?.map((id) => {
      const m = team.value.members.find((m) => m.id === id && m.digital)
      return m ? employeeLabel(m) : '已移除'
    })
    .join('、')
  return [agents && 'Agent · ' + agents, employees && '工号 · ' + employees + '（仅岗位工作）']
    .filter(Boolean)
    .join(' 且 ')
}

export function skillBindings(id: string) {
  return team.value.agents.flatMap((a) => {
    const draft = a.draft.skills.find((b) => b.id === id)
    const live = liveOf(a)?.config.skills.find((b) => b.id === id)
    const versions = [draft && '草稿 v' + draft.v, live && '在线 v' + live.v].filter(Boolean)
    return versions.length ? [a.draft.name + '（' + versions.join('、') + '）'] : []
  })
}

export const postOnly = '仅指定工号的岗位工作可用，工号还须绑定此 Agent。试跑和个人委托会跳过此技能。'

export function needsReview(config: AgentConfig) {
  return (
    !publish.value ||
    !!team.value.requireReview ||
    config.skills.some((link) => {
      const s = team.value.skills.find((item) => item.id === link.id)
      return s && canSkill(s, 'bind') && !canSkill(s, 'publish')
    })
  )
}

export function skillRelease(config: AgentConfig, agentId: string | undefined, request: boolean) {
  const restricted: string[] = []
  for (const link of config.skills) {
    const s = team.value.skills.find((item) => item.id === link.id)
    if (!s) return { issue: '有技能已移除或无权访问，请重新授权或移除绑定' }
    const name = '「' + s.name + '」'
    if (!s.enabled || !skillVersion(s, link.v)) return { issue: name + '版本不可用，请恢复技能或重新绑定' }
    if (s.scope === 'personal') return { issue: name + '仅供个人试跑，请改为专属或团队共享，或移除绑定' }
    if (!skillMatchesAgent(s, agentId)) return { issue: name + '未授权此 Agent，请调整使用范围或移除绑定' }
    if (request && !canSkill(s, 'bind')) return { issue: '请先取得' + name + '的绑定权再提交审核' }
    if (!request && (!publish.value || !canSkill(s, 'publish')))
      return { issue: '请由有' + name + '发布权的团队发布人或管理员发布' }
    if (s.scope === 'restricted') restricted.push(name + ' v' + link.v + ' · ' + skillTargets(s))
  }
  return { issue: '', restricted }
}
