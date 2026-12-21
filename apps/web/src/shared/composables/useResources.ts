import { computed, ref } from 'vue'
import { liveOf, type Agent } from '@mira/domain/types'

export function useResourceFilter() {
  const keyword = ref('')
  const section = ref('全部')
  const needle = computed(() => keyword.value.trim().toLowerCase())
  const matches = (...values: string[]) =>
    !needle.value || values.join(' ').toLowerCase().includes(needle.value)
  function reset() {
    keyword.value = ''
    section.value = '全部'
  }
  return { keyword, section, matches, reset }
}

// An agent may use the same dependency in its draft and its published version.
export function bindingCounts(agents: readonly Agent[], key: 'services' | 'skills') {
  const counts = new Map<string, number>()
  for (const agent of agents) {
    const ids = new Set(agent.draft[key].map((item) => item.id))
    for (const item of liveOf(agent)?.config[key] ?? []) ids.add(item.id)
    for (const id of ids) counts.set(id, (counts.get(id) ?? 0) + 1)
  }
  return counts
}
