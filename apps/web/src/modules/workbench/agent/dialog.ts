import { ref, shallowRef, watch } from 'vue'
import { current } from '../../../router/navigation.ts'
import { principal } from '../../../utils/request/platform.ts'

// A failed workspace check unmounts the page. Keep only the target, never the messages.
export const start = shallowRef<{ agentId: string; basisId: string; reference?: string }>()
export const turnId = ref<string>()

export function clearDialog() {
  start.value = undefined
  turnId.value = undefined
}

watch([current, principal], clearDialog, { flush: 'sync' })
