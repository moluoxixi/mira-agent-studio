import { ref } from 'vue'
import { ui } from '../composables/useUi.ts'

export const current = ref(location.hash.slice(1) || 'home')
type Entry = { scope: string; space?: string | null }
// Only the requested space and an opaque history marker survive a reload. The server reauthorises it.
let entry: Entry = {
  scope: window.history.state?.scope ?? crypto.randomUUID(),
  space: window.history.state?.space,
}
export function requestedSpace() {
  return entry.space
}

export function leave() {
  return !ui.dirty || window.confirm('当前草稿尚未保存，确定放弃本次修改吗？')
}

export function go(path: string, force = false) {
  if (!force && !leave()) return
  ui.dirty = false
  if (location.hash !== '#' + path) window.history.pushState(entry, '', '#' + path)
  current.value = path
}

// A history entry belongs to the scope where it was opened, even if the new space has the same IDs.
export function resetNavigation(space?: string | null) {
  entry = { scope: crypto.randomUUID(), space }
  window.history.replaceState(entry, '', '#home')
  current.value = 'home'
}

export function listenForNavigation() {
  window.history.replaceState(entry, '')
  function onHashChange() {
    if (window.history.state?.scope && window.history.state.scope !== entry.scope)
      window.history.replaceState(entry, '', '#unavailable')
    const next = location.hash.slice(1) || 'home'
    if (next === current.value) return
    if (!leave()) {
      window.history.replaceState(entry, '', '#' + current.value)
      return
    }
    window.history.replaceState(entry, '')
    ui.dirty = false
    current.value = next
  }
  function beforeUnload(e: BeforeUnloadEvent) {
    if (ui.dirty) {
      e.preventDefault()
      e.returnValue = true
    }
  }
  window.addEventListener('popstate', onHashChange)
  window.addEventListener('hashchange', onHashChange)
  window.addEventListener('beforeunload', beforeUnload)
  return () => {
    window.removeEventListener('popstate', onHashChange)
    window.removeEventListener('hashchange', onHashChange)
    window.removeEventListener('beforeunload', beforeUnload)
  }
}
