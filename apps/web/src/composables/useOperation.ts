import { onScopeDispose, ref } from 'vue'
import { explain } from '../utils/request/platform.ts'

export function useOperation() {
  const busy = ref(false)
  const error = ref('')
  const success = ref('')
  let closed = false
  onScopeDispose(() => {
    closed = true
  })
  async function run(work: () => Promise<unknown>, message = '') {
    if (busy.value || closed) return
    busy.value = true
    error.value = ''
    success.value = ''
    try {
      await work()
      if (!closed) success.value = message
    } catch (cause) {
      if (!closed) error.value = explain(cause)
    } finally {
      busy.value = false
    }
  }
  return { busy, error, success, run }
}
