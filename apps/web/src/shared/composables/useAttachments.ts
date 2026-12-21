import { computed, ref, onScopeDispose } from 'vue'
import type { ResourceFile } from '@mira/contracts/files'

// Both task submission and staff assignments use the same attachment limits.
// Keep extracted objects intact so their original File can be uploaded later.
const countLimit = '每轮最多添加 4 份附件，请先移除其他附件'
export function attachmentLimit(files: ResourceFile[], adding: ResourceFile[]) {
  if (files.length + adding.length > 4) return countLimit
  if ([...files, ...adding].reduce((sum, f) => sum + f.text.length, 0) > 120000)
    return '附件合计不超过 12 万字，请移除其他附件后重试'
  return ''
}

export function useAttachments(extract: (source: File) => Promise<ResourceFile>) {
  const files = ref<ResourceFile[]>([])
  const reading = ref(false)
  let generation = 0
  const why = computed(() =>
    reading.value ? '正在读取附件，完成后可继续添加' : files.value.length >= 4 ? countLimit : '',
  )
  function clear() {
    generation++
    files.value = []
    reading.value = false
  }
  onScopeDispose(() => {
    generation++
  })

  async function append(list: File[]) {
    if (!list.length || reading.value) return
    if (files.value.length + list.length > 4) throw Error(countLimit)
    const current = ++generation
    const additions: ResourceFile[] = []
    reading.value = true
    try {
      for (const file of list) {
        additions.push(await extract(file))
        if (current !== generation) return
      }
      // Use the current list. A user can remove an earlier file while a new one is read.
      const blocked = attachmentLimit(files.value, additions)
      if (blocked) throw Error(blocked)
      files.value.push(...additions)
    } catch (error) {
      if (current === generation) throw error
    } finally {
      if (current === generation) reading.value = false
    }
  }
  return { files, reading, why, append, clear }
}
