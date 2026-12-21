<script lang="ts">
import { computed, onBeforeUnmount, onMounted, ref, watch } from 'vue'
import { api, current, data, go, now, refresh, ui } from '../../../app/studio'

// App keys pages by team and full hash. Keep a link local to that visit.
// Closing a dialog never pushes another history entry or reopens it on a poll.
export function useInboxTarget(id?: string) {
  const target = ref(id || '')
  const missing = ref(false)
  const viewer = computed(() => {
    const s = data.value
    return s && [s.team.id, s.me.id, s.role, !!s.me.operator, current.value].join('/')
  })
  function deny() {
    if (!target.value) return
    missing.value = true
    target.value = ''
  }
  watch(viewer, deny, { flush: 'sync' })

  // Studio pauses workspace synchronization inside dialogs. Check its same
  // membership/stamp endpoint while a linked dialog is still open.
  let disposed = false,
    checking = false
  async function check() {
    const snapshot = data.value
    if (!snapshot || !target.value || !ui.modalCount || ui.pending || document.hidden || checking) return
    checking = true
    try {
      const { changed } = await api<{ changed: boolean }>(
        'sync',
        { team: snapshot.team.id, stamp: snapshot.stamp },
        snapshot.me.id,
      )
      if (changed && !disposed && target.value && snapshot === data.value) await refresh(snapshot.team.id)
    } catch {
      if (!disposed && snapshot === data.value) deny()
    } finally {
      checking = false
    }
  }
  if (id) {
    watch(now, check)
    onMounted(() => document.addEventListener('visibilitychange', check))
    onBeforeUnmount(() => {
      disposed = true
      document.removeEventListener('visibilitychange', check)
    })
  }
  return { target, missing, deny, viewer }
}
</script>
<script setup lang="ts">
defineProps<{ list: string; label: string }>()
</script>
<template>
  <div class="info warn row wrap" role="alert">
    <span class="grow">无法查看这条待办。事项可能已办结、已转交或不在当前团队与账号的可见范围内。</span>
    <button class="text-btn" @click="go('home')">返回待办</button>
    <button class="text-btn" @click="go(list)">{{ label }}</button>
  </div>
</template>
