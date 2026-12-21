import { onMounted, onBeforeUnmount } from 'vue'

// Dialogs pause the workspace refresh. Only poll while the tab is visible,
// and recheck immediately when returning to a background tab.
export function useVisibleCheck(check: () => Promise<unknown>, interval = 5000) {
  let active = false
  let timer: number | undefined
  async function run() {
    if (active || document.hidden) return
    active = true
    try {
      await check()
    } finally {
      active = false
    }
  }
  onMounted(() => {
    timer = window.setInterval(run, interval)
    document.addEventListener('visibilitychange', run)
  })
  onBeforeUnmount(() => {
    if (timer !== undefined) window.clearInterval(timer)
    document.removeEventListener('visibilitychange', run)
  })
}
