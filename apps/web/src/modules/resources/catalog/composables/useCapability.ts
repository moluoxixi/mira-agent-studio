import { ref, shallowRef, watch } from 'vue'
import type { CapabilityDescription, CapabilityRef } from '@mira/contracts/capabilities'
import { useLatest } from '../../../../composables/useLatest.ts'
import { explain, principal } from '../../../../utils/request/platform.ts'
import { describeCapability } from '../client.ts'

export function useCapability(target: () => CapabilityRef) {
  const detail = shallowRef<CapabilityDescription>()
  const error = ref('')
  const busy = ref(false)
  const identity = () => JSON.stringify(target())
  const latest = useLatest(identity)
  function close() {
    latest.cancel()
    detail.value = undefined
    error.value = ''
    busy.value = false
  }
  watch([identity, principal], close, { flush: 'sync' })
  async function inspect() {
    close()
    const keep = latest.begin()
    busy.value = true
    try {
      const result = await describeCapability(target())
      if (keep()) detail.value = result
    } catch (cause) {
      if (keep()) error.value = explain(cause)
    } finally {
      if (keep()) busy.value = false
    }
  }
  return { detail, busy, error, inspect, close }
}
