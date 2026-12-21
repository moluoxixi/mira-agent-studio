import { computed, ref, watch, type Ref } from 'vue'
import type { ResourceFile } from '@mira/contracts/files'
import type { PolicyLibrary } from '@mira/domain/knowledge'
import { useLatest } from '../../../shared/composables/useLatest.ts'

export function useDocumentBatch(
  library: Ref<PolicyLibrary | undefined>,
  scope: () => string,
  canEdit: () => boolean,
  extract: (file: File) => Promise<ResourceFile>,
) {
  const file = ref<HTMLInputElement>()
  const pending = ref<(ResourceFile & { replace?: { id: string; v: number } })[]>([])
  const reading = ref(false)
  const progress = ref('')
  const failed = ref<{ file: File; reason: string }[]>([])
  function clear() {
    request.cancel()
    pending.value = []
    failed.value = []
    progress.value = ''
    reading.value = false
  }
  const request = useLatest(scope)
  watch(
    scope,
    () => {
      clear()
    },
    { flush: 'sync' },
  )
  const conflict = computed(() =>
    pending.value.find(
      (f, i, arr) =>
        !f.name.trim() ||
        arr.some((x, j) => i !== j && x.name.trim() === f.name.trim()) ||
        (f.replace
          ? !library.value?.documents?.some(
              (d) => d.id === f.replace?.id && d.name === f.name.trim() && d.v === f.replace?.v,
            )
          : library.value?.documents?.some((d) => d.name === f.name.trim())),
    ),
  )

  async function prepare(list: File[], tolerateErrors = false) {
    if (file.value) file.value.value = ''
    if (!list.length || !canEdit() || reading.value) return false
    if (list.length > 16) throw Error('每次最多选择 16 份文档')
    const active = request.begin()
    const next: ResourceFile[] = []
    const errors: typeof failed.value = []
    failed.value = []
    reading.value = true
    try {
      for (const [i, source] of list.entries()) {
        progress.value = '读取 ' + (i + 1) + ' / ' + list.length
        try {
          next.push(await extract(source))
        } catch (e) {
          if (!tolerateErrors) throw e
          errors.push({ file: source, reason: e instanceof Error ? e.message : '读取失败，请检查文件' })
        }
        if (!active() || !canEdit()) return false
      }
      pending.value = next
      failed.value = errors
      return true
    } catch (error) {
      if (!active() || !canEdit()) return false
      throw error
    } finally {
      if (active()) {
        reading.value = false
        progress.value = ''
      }
    }
  }
  async function retry(index: number) {
    const row = failed.value[index]
    if (!row || !canEdit() || reading.value) return
    const active = request.begin()
    reading.value = true
    try {
      const file = await extract(row.file)
      if (!active() || !canEdit()) return
      failed.value.splice(index, 1)
      pending.value.push(file)
    } catch (e) {
      if (active() && canEdit()) row.reason = e instanceof Error ? e.message : '读取失败'
    } finally {
      if (active()) reading.value = false
    }
  }
  return { pending, file, conflict, reading, prepare, failed, retry, progress, clear }
}
