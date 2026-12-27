import { computed, onScopeDispose, reactive, shallowRef, watch } from 'vue'
import { useOperation } from '../../../../composables/useOperation'
import { ui } from '../../../../composables/useUi'
import { PlatformError, principal, requestId } from '../../../../utils/request/platform'

type Request = { key: string; action: (key: string) => Promise<unknown>; message: string }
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
  watch(
    unsaved,
    (v) => {
      ui.dirty = v
    },
    { immediate: true, flush: 'sync' },
  )
  onScopeDispose(() => {
    active = false
    ui.dirty = false
    pending.value = undefined
  })
  function execute(operation: Request) {
    return run(async () => {
      try {
        guard()
        await operation.action(operation.key)
        pending.value = undefined
      } catch (error) {
        const uncertain =
          error instanceof PlatformError
            ? error.status >= 500 || ['DELIVERY_UNKNOWN', 'BAD_RESPONSE'].includes(error.code)
            : error instanceof TypeError || error instanceof DOMException
        pending.value = uncertain && active ? operation : undefined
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
