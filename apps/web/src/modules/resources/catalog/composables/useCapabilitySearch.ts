import { computed, ref, shallowRef, watch } from 'vue'
import type {
  CapabilityDescription,
  CapabilityKind,
  CapabilityPage,
  SearchQuery,
} from '@mira/contracts/capabilities'
import { useLatest } from '../../../../composables/useLatest.ts'
import { explain, PlatformError, principal, requestId } from '../../../../utils/request/platform.ts'
import { describeCapability, searchCapabilities } from '../client.ts'

type Attempt = { input: SearchQuery; pages: string[] }

export function useCapabilitySearch(purpose: () => SearchQuery['purpose'], kind: () => CapabilityKind | '') {
  const query = ref('')
  const page = ref<CapabilityPage>()
  const pages = shallowRef<string[]>([])
  const error = ref('')
  const notice = ref('')
  const busy = ref(false)
  const blocked = ref(false)
  const retry = shallowRef<Attempt>()
  const target = ref<CapabilityDescription>()
  const active = () => JSON.stringify([query.value, purpose(), kind()])
  const latest = useLatest(active)
  const reason = computed(
    () =>
      (blocked.value && '请先完成描述修改或收起复核') ||
      (busy.value && '正在核对结果，请等待完成') ||
      (!query.value.trim() && '请输入需要查找的业务能力') ||
      (query.value.trim().length > 200 && '检索内容最多 200 字，请缩短后再查找'),
  )
  function reset() {
    latest.cancel()
    busy.value = blocked.value = false
    page.value = target.value = retry.value = undefined
    pages.value = []
    error.value = notice.value = ''
  }
  // Clear names, counts, detail, cursors and pending retries together. No page survives a scope switch.
  watch([active, principal], reset, { flush: 'sync' })
  function unavailable() {
    reset()
    error.value = '当前权限、版本或检索范围已变化，请重新搜索。'
  }
  async function execute(attempt: Attempt) {
    if (reason.value) return
    reset()
    const keep = latest.begin()
    busy.value = true
    try {
      const result = await searchCapabilities(attempt.input)
      if (!keep()) return
      if (result.next && attempt.pages.includes(result.next)) return unavailable()
      pages.value = attempt.pages
      page.value = result
    } catch (e) {
      if (!keep()) return
      if (e instanceof PlatformError && [401, 403, 404, 409].includes(e.status)) return unavailable()
      error.value = explain(e)
      if (
        e instanceof TypeError ||
        e instanceof DOMException ||
        (e instanceof PlatformError && (e.status >= 500 || e.status === 429))
      )
        retry.value = attempt
    } finally {
      if (keep()) busy.value = false
    }
  }
  function search(direction: 'first' | 'next' | 'previous' | 'retry' = 'first') {
    if (reason.value) return
    if (direction === 'retry') return retry.value ? execute(retry.value) : undefined
    let trail = ['']
    if (direction === 'next') {
      if (!page.value?.next) return
      trail = [...pages.value, page.value.next]
    } else if (direction === 'previous') {
      if (pages.value.length < 2) return
      trail = pages.value.slice(0, -1)
    }
    const filter = kind(),
      cursor = trail.at(-1)
    return execute({
      input: {
        requestId: requestId(),
        query: query.value.trim(),
        purpose: purpose(),
        pageSize: 20,
        ...(filter ? { kind: filter } : {}),
        ...(cursor ? { cursor } : {}),
      },
      pages: trail,
    })
  }
  async function inspect(item: CapabilityDescription) {
    if (reason.value || !page.value?.items.some((row) => row.capabilityId === item.capabilityId)) return
    target.value = undefined
    error.value = notice.value = ''
    const keep = latest.begin()
    busy.value = true
    try {
      const current = await describeCapability(item.ref)
      if (!keep()) return
      if (
        current.capabilityId !== item.capabilityId ||
        current.definition.digest !== item.definition.digest ||
        current.access.path !== item.access.path ||
        current.access.bind !== item.access.bind ||
        current.access.request !== item.access.request ||
        current.access.copy !== item.access.copy
      )
        return unavailable()
      target.value = current
      return current
    } catch {
      if (keep()) unavailable()
    } finally {
      if (keep()) busy.value = false
    }
  }
  async function choose(
    item: CapabilityDescription,
    select: (item: CapabilityDescription, keep: () => boolean) => Promise<string>,
  ) {
    if (!item.access.bind) return
    const current = await inspect(item)
    if (!current?.access.bind || !target.value || target.value.capabilityId !== current.capabilityId) return
    const keep = latest.begin()
    busy.value = true
    try {
      const result = await select(current, keep)
      if (keep()) notice.value = result
    } catch (cause) {
      if (!keep()) return
      if (cause instanceof PlatformError || cause instanceof TypeError) return unavailable()
      error.value = explain(cause)
    } finally {
      if (keep()) busy.value = false
    }
  }
  function changed(description: CapabilityDescription['description']) {
    const item = target.value
    if (!item) return
    item.description = description
    const old = page.value?.items.find((row) => row.capabilityId === item.capabilityId)
    if (old) old.description = description
  }
  return {
    query,
    page,
    pages,
    reason,
    busy,
    error,
    notice,
    choose,
    retry,
    blocked,
    target,
    reset,
    unavailable,
    search,
    inspect,
    changed,
  }
}
