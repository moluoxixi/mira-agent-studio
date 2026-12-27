import { onScopeDispose, shallowRef, watch } from 'vue'

// A page needs one wake-up at the nearest deadline, regardless of the number of rows.
export function useExpiration(deadlines: () => readonly (number | undefined)[]) {
  const now = shallowRef(Date.now())
  let alarm: ReturnType<typeof setTimeout> | undefined
  function refresh() {
    clearTimeout(alarm)
    now.value = Date.now()
    let next = Infinity
    for (const deadline of deadlines()) {
      if (deadline !== undefined && deadline > now.value && deadline < next) next = deadline
    }
    if (next !== Infinity) alarm = setTimeout(refresh, Math.min(next - now.value, 2147483647))
  }
  watch(() => [...deadlines()], refresh, { immediate: true, flush: 'sync' })
  onScopeDispose(() => clearTimeout(alarm))
  return (deadline: number) => !Number.isFinite(deadline) || deadline <= Math.max(now.value, Date.now())
}
