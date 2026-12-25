import { computed, ref } from 'vue'
import { isEditor } from '@mira/domain/types'
import type { Skill, SkillRight } from '@mira/contracts/skills'
import { team, state, member } from '../../../../composables/useSession'
import { clone } from '../../../../utils/clone'
import { skillBindings, type SkillAccess } from '../skillAccess'
export function useSkillAudience(skill: Skill | undefined, props: { agentId?: string }) {
  const owner = skill?.owner ?? state.value.me.id
  const ownerName = owner ? member(owner) : '已离开团队'
  const agentIds = ref([...(skill?.agentIds || (props.agentId ? [String(props.agentId)] : []))])
  const employeeIds = ref([...(skill?.employeeIds || [])])
  const mode = ref(
    skill?.scope === 'restricted'
      ? agentIds.value.length
        ? employeeIds.value.length
          ? 'both'
          : 'agent'
        : 'employee'
      : skill?.scope || 'personal',
  )
  const byAgent = computed(() => mode.value === 'agent' || mode.value === 'both')
  const byEmployee = computed(() => mode.value === 'employee' || mode.value === 'both')
  const employees = computed(() => team.value.members.filter((m) => m.digital))
  const editors = computed(() =>
    team.value.members.filter((m) => !m.digital && isEditor(m.role) && m.id !== owner),
  )
  const rights: Record<SkillRight, string> = {
    read: '阅读',
    edit: '编辑',
    bind: '绑定',
    publish: '发布',
    export: '复制导出',
    grant: '转授权',
  }
  const needsRead: SkillRight[] = ['edit', 'export', 'grant']
  const grants = ref<NonNullable<Skill['grants']>>(clone(skill?.grants || {}))
  function toggleRight(id: string, right: SkillRight) {
    const current = grants.value
    const remove = (key: SkillRight) => {
      const ids = current[key]?.filter((v) => v !== id)
      if (ids?.length) current[key] = ids
      else delete current[key]
    }
    const add = (key: SkillRight) => {
      if (!current[key]?.includes(id)) current[key] = [...(current[key] || []), id]
    }
    if (current[right]?.includes(id)) {
      remove(right)
      if (right === 'read') needsRead.forEach(remove)
    } else {
      add(right)
      if (needsRead.includes(right)) add('read')
    }
  }
  const access = computed<SkillAccess>(() => {
    if (mode.value === 'team' || mode.value === 'personal') return { scope: mode.value }
    return {
      scope: 'restricted',
      agentIds: byAgent.value ? agentIds.value : undefined,
      employeeIds: byEmployee.value ? employeeIds.value : undefined,
      grants: grants.value,
    }
  })
  const different = (a: string[] = [], b: string[] = []) =>
    a.length !== b.length || a.some((id) => !b.includes(id))
  const scopeChanged = computed(
    () =>
      !!skill &&
      (skill.scope !== access.value.scope ||
        different(skill.agentIds, access.value.agentIds) ||
        different(skill.employeeIds, access.value.employeeIds)),
  )
  const grantChanges = computed(() =>
    (Object.keys(rights) as SkillRight[]).flatMap((right) => {
      const before = skill?.grants?.[right] || []
      const after = access.value.grants?.[right] || []
      return different(before, after)
        ? [
            {
              label: rights[right],
              before: before.map(member).join('、') || '无',
              after: after.map(member).join('、') || '无',
            },
          ]
        : []
    }),
  )
  const accessChanged = computed(() => !!skill && (scopeChanged.value || grantChanges.value.length > 0))
  const bindings = computed(() => (skill ? skillBindings(skill.id) : []))
  return {
    ownerName,
    agentIds,
    employeeIds,
    mode,
    byAgent,
    byEmployee,
    employees,
    editors,
    rights,
    grants,
    toggleRight,
    access,
    scopeChanged,
    grantChanges,
    accessChanged,
    bindings,
  }
}
