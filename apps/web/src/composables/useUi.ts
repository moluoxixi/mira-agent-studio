import { onScopeDispose, reactive, ref, watch } from 'vue'

// The page editor and embedded editors may have unsaved input independently.
const pageDirty = ref(false)
const editors = reactive(new Set<symbol>())
export const ui = reactive({
  get dirty() {
    return pageDirty.value || editors.size > 0
  },
  set dirty(value: boolean) {
    pageDirty.value = value
  },
})

export function useUnsaved(changed: () => boolean) {
  const owner = Symbol()
  watch(
    changed,
    (dirty) => {
      if (dirty) editors.add(owner)
      else editors.delete(owner)
    },
    { immediate: true, flush: 'sync' },
  )
  onScopeDispose(() => editors.delete(owner))
}
