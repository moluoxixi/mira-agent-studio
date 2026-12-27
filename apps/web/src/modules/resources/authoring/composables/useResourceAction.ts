import type { ResourceCommand } from '@mira/contracts/operations'
import { computed, onScopeDispose, reactive, shallowRef } from 'vue'
import { useOperation } from '../../../../composables/useOperation'
import { useUnsaved } from '../../../../composables/useUi'
import { PlatformError, principal, requestId } from '../../../../utils/request/platform'

type Request = { key: string; action: (command: ResourceCommand) => Promise<unknown>; message: string }
export function useResourceAction(dirty: () => boolean = () => false) {
  const { busy, run, error, success } = useOperation()
  const pending = shallowRef<Request>()
  const identity = principal.value
  let active = true
  const guard = () => {
    if (!active || principal.value !== identity) throw new PlatformError(409, 'STALE_SCOPE')
  }
  const unsaved = computed(() => dirty() || !!pending.value)
  const reason = computed(() =>
    busy.value ? '当前操作完成后可继续' : pending.value ? '请先按原操作号核对结果' : false,
  )
  useUnsaved(() => unsaved.value)
  onScopeDispose(() => {
    active = false
    pending.value = undefined
  })
  function execute(operation: Request) {
    return run(async () => {
      try {
        guard()
        const requestId = operation.key
        await operation.action(pending.value ? { requestId, lookupOnly: true } : { requestId })
        pending.value = undefined
      } catch (error) {
        pending.value = active && PlatformError.uncertain(error) ? operation : undefined
        throw error
      }
    }, operation.message)
  }
  function submit(action: Request['action'], message = '') {
    if (reason.value) return
    return execute({ key: requestId(), action, message })
  }
  const retry = () => {
    if (pending.value) return execute(pending.value)
  }
  const discard = () => !reason.value && (!dirty() || window.confirm('草稿还未保存。要放弃本次修改吗？'))
  return reactive({
    busy,
    run,
    error,
    success,
    reason,
    submit,
    retry,
    guard,
    discard,
    unsaved,
    key: computed(() => pending.value?.key),
  })
}
export type ResourceAction = ReturnType<typeof useResourceAction>
