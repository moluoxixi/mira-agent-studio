<script lang="ts">
import { computed, onBeforeUnmount, onMounted, ref, watch } from 'vue'
import { api, current, data, now, page } from '../../../app/studio'
import type { InboxCount } from '@mira/domain/inbox'

const viewer = computed(
  () =>
    data.value && [data.value.me.id, data.value.team.id, data.value.role, !!data.value.me.operator].join('/'),
)
const badge = ref<{ viewer: string; unread: number }>()
let version = 0
// Keep only the number in memory. A slow count request must not undo a read.
export function setInboxBadge(user: string, team: string, unread?: number) {
  if (!viewer.value || data.value?.me.id !== user || data.value.team.id !== team) return
  ++version
  badge.value = unread === undefined ? undefined : { viewer: viewer.value, unread }
}
</script>
<script setup lang="ts">
const unread = computed(() => (badge.value?.viewer === viewer.value ? badge.value?.unread : 0))
let timer = 0
function schedule() {
  const n = ++version
  clearTimeout(timer)
  if (document.hidden || page.value === 'home' || !viewer.value) return
  const key = viewer.value
  timer = window.setTimeout(async () => {
    const state = data.value
    if (!state || version !== n) return
    try {
      const v = await api<InboxCount>('inbox', { team: state.team.id, op: 'count' }, state.me.id)
      if (n === version && key === viewer.value) setInboxBadge(state.me.id, state.team.id, v.unread)
    } catch {
      if (n === version) badge.value = undefined
    }
  }, 180)
}
watch([viewer, current, now, () => data.value?.stamp], schedule)
onMounted(() => {
  schedule()
  document.addEventListener('visibilitychange', schedule)
})
onBeforeUnmount(() => {
  ++version
  badge.value = undefined
  clearTimeout(timer)
  document.removeEventListener('visibilitychange', schedule)
})
</script>
<template>
  <span
    v-if="unread"
    class="badge"
    :title="'站内未读 ' + unread + ' 条'"
    :aria-label="'站内未读 ' + unread + ' 条'"
    >{{ unread > 99 ? '99+' : unread }}</span
  >
</template>
