import { computed } from 'vue'
import { last } from '@mira/domain/types'
import { member, team, state } from '../../../../composables/useSession'
import { canSkill, skillTargets } from '../skillAccess'
import { bindingCounts, useResourceFilter } from '../../../../composables/useResources'
export function useSkills() {
  const { keyword, section, matches, reset } = useResourceFilter()
  const sections = ['全部', '团队共享', '指定对象', '仅自己', '草稿', '已停用']
  const usage = computed(() => bindingCounts(team.value.agents, 'skills'))
  const skills = computed(() =>
    team.value.skills.filter(
      (s) =>
        matches(
          s.name,
          s.slug,
          member(s.owner),
          skillTargets(s),
          canSkill(s, 'read') ? last(s.versions).description : '',
        ) &&
        (section.value === '全部' ||
          (section.value === '已停用' && !s.enabled) ||
          (section.value === '团队共享' && s.scope === 'team') ||
          (section.value === '指定对象' && s.scope === 'restricted') ||
          (section.value === '仅自己' && s.scope === 'personal' && s.owner === state.value.me.id)),
    ),
  )
  return { keyword, section, sections, skills, usage, reset, matches }
}
