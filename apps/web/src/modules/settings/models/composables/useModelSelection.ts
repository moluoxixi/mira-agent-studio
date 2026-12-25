import { computed, ref, watch, type Ref } from 'vue'
import type { ModelSelection, Model } from '@mira/contracts/models'

export function useModelSelection(team: Ref<ModelSelection>, providers: Ref<Model[]>) {
  const preferred = ref('')
  const enabled = ref<string[]>([])
  const current = computed(() => ({ models: [...team.value.models], defaultModel: team.value.defaultModel }))
  const previous = ref(current.value)
  const changed = computed(() => JSON.stringify(current.value) !== JSON.stringify(previous.value))
  const available = computed(() => new Set(providers.value.map((p) => p.id)))
  function reset() {
    previous.value = current.value
    enabled.value = current.value.models.filter((id) => available.value.has(id))
    preferred.value = current.value.defaultModel
  }
  reset()
  const dirty = computed(
    () =>
      previous.value.defaultModel !== preferred.value ||
      JSON.stringify(enabled.value) !==
        JSON.stringify(previous.value.models.filter((id) => available.value.has(id))),
  )
  watch(current, () => {
    if (!dirty.value) reset()
  })
  function enable(id: string, selected: boolean) {
    if (selected && !enabled.value.includes(id)) enabled.value.push(id)
    if (!selected) enabled.value = enabled.value.filter((item) => item !== id)
  }
  function prefer(id: string) {
    enable(id, true)
    preferred.value = id
  }
  const problem = computed(() => {
    if (changed.value || enabled.value.some((id) => !available.value.has(id)))
      return '团队模型配置已更新，请重新载入后再保存'
    if (!enabled.value.includes(preferred.value)) return '请启用默认模型或改选一个已启用模型'
    return ''
  })
  const selection = computed(() => ({ models: [...enabled.value], defaultModel: preferred.value }))
  return { preferred, enabled, previous, selection, prefer, enable, problem, changed, reset }
}
