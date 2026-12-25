import { computed, onBeforeUnmount, onMounted, ref, watch } from 'vue'
import { requestSync } from '../api'
import { current } from '../../../../router/navigation'
import { data } from '../../../../composables/useSession'
import { now } from '../../../../utils/time'
import { refresh } from '../../../../composables/useWorkspace'
import { ui } from '../../../../composables/useUi'

// Workbench keys pages by team and full hash. Keep a link local to that visit.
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

  // Workspace polling pauses inside dialogs. Recheck access while this link is open.
  let disposed = false,
    checking = false
  async function check() {
    const snapshot = data.value
    if (!snapshot || !target.value || !ui.modalCount || ui.pending || document.hidden || checking) return
    checking = true
    try {
      const { changed } = await requestSync<{ changed: boolean }>(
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
