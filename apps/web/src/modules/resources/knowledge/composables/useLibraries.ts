import { computed, ref } from 'vue'
import {
  boundResources,
  providerProfile,
  isLibrary,
  libraryEpoch,
  type PolicyLibrary,
} from '@mira/domain/knowledge'
import { admin } from '../../../../permissions/access'
import { team, state } from '../../../../composables/useSession'
export function useLibraries() {
  const libraries = computed<PolicyLibrary[]>(() =>
    team.value.services.filter((s) => isLibrary(s) && (admin.value || s.knowledgeAccess !== 'none')),
  )
  const selected = ref(libraries.value[0]?.id || '')
  const library = computed(() => libraries.value.find((s) => s.id === selected.value))
  const controlled = computed(() => !!(library.value?.sourceState || library.value?.policy?.custody))
  const sourceLabels = { active: '已联验 · 只读', pending: '待接入', paused: '已暂停', revoked: '已停止' }
  const status = (s: PolicyLibrary) =>
    s.sourceState && s.sourceState !== 'active'
      ? sourceLabels[s.sourceState]
      : !s.enabled || !s.allowed.length
        ? '未授权'
        : s.sourceState
          ? sourceLabels[s.sourceState]
          : s.type === 'ragflow'
            ? '普通检索 · 未联验'
            : '已启用'
  const canRead = computed(
    () =>
      library.value?.knowledgeAccess === 'read' &&
      (!!library.value.documents || library.value.type === 'ragflow'),
  )
  const organize = computed(
    () =>
      admin.value &&
      canRead.value &&
      library.value?.type === 'knowledge' &&
      !library.value?.homeTeam &&
      !library.value.sourceState &&
      library.value.enabled &&
      !!library.value.allowed.length &&
      !library.value?.policy?.grants.find((g) => g.id === state.value.me.id)?.docs,
  )
  const maintain = computed(
    () => organize.value && !!library.value && providerProfile(library.value).writable,
  )
  const tabs = computed(() => [
    ...(canRead.value ? ['文档'] : []),
    '检索测试',
    ...(library.value?.type === 'knowledge' && !library.value.index?.active ? ['制度与核验'] : []),
    ...(!library.value?.homeTeam ? ['复核待办'] : []),
    ...(library.value?.sourceState ? ['原库接入'] : []),
    ...(admin.value && !library.value?.homeTeam ? ['权限与设置'] : []),
  ])
  const bound = computed(
    () =>
      team.value.agents.filter((a) => boundResources(a.draft).some((s) => s.id === selected.value)).length,
  )
  const accessStamp = computed(() =>
    [state.value.me.id, team.value.id, libraryEpoch(library.value)].join('/'),
  )

  return {
    libraries,
    selected,
    library,
    controlled,
    status,
    canRead,
    maintain,
    organize,
    tabs,
    bound,
    accessStamp,
  }
}
