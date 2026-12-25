import { onScopeDispose, watch } from 'vue'

// A → B → A is still a new selection. Invalidate even when Vue batches updates.
export function useLatest(scope: () => string) {
  let generation = 0
  let disposed = false
  const cancel = () => {
    generation++
  }
  watch(scope, cancel, { flush: 'sync' })
  onScopeDispose(() => {
    disposed = true
    cancel()
  })
  function begin() {
    const value = ++generation
    return () => !disposed && generation === value
  }
  return { begin, cancel }
}
