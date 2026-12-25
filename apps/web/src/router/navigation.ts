import { computed, ref } from 'vue'
import type { Agent } from '@mira/domain/types'
import { data, team } from '../composables/useSession.ts'
import { ui, close } from '../composables/useUi.ts'
export const current = ref(location.hash.slice(1) || 'home')
export const page = computed(() => current.value.split('/')[0])
export const routeTeam = computed(() =>
  ['edit', 'use', 'chat', 'staff', 'runs', 'logs'].includes(page.value) ? current.value.split('/')[2] : '',
)
export const active = computed(() => {
  const id = current.value.split('/')[1]
  return team.value.agents.find((agent) => agent.id === id)
})
export function leave() {
  return (
    (!ui.dirty && !ui.skillDirty && !ui.mcpDirty) || window.confirm('当前草稿尚未保存，确定放弃本次修改吗？')
  )
}
export function go(path: string, force = false) {
  if (!force && !leave()) return
  if (path.startsWith('edit/') && path.split('/').length === 2) path += '/' + team.value.id
  ui.dirty = false
  ui.mobile = false
  close()
  current.value = path
  location.hash = path
  window.scrollTo(0, 0)
}
export const publishedLink = (agent: Agent) => location.origin + '/#chat/' + agent.id + '/' + team.value.id
export const conversationLink = (id: string, session?: string) =>
  'chat/' + id + '/' + team.value.id + (session ? '/' + session : '')
export function openChat(id: string, session?: string) {
  go(conversationLink(id, session))
}

export function listenForNavigation(init: () => Promise<void>) {
  function onHashChange() {
    const next = location.hash.slice(1) || 'home'
    if (next === current.value) return
    if (!leave()) {
      location.hash = current.value
      return
    }
    if (next.startsWith('edit/')) ui.editorKey++
    ui.dirty = false
    ui.mobile = false
    close()
    current.value = next
    if (data.value && routeTeam.value && team.value.id !== routeTeam.value) void init()
  }
  function beforeUnload(e: BeforeUnloadEvent) {
    if (ui.dirty || ui.skillDirty || ui.mcpDirty) {
      e.preventDefault()
      e.returnValue = true
    }
  }
  window.addEventListener('hashchange', onHashChange)
  window.addEventListener('beforeunload', beforeUnload)
  return () => {
    window.removeEventListener('hashchange', onHashChange)
    window.removeEventListener('beforeunload', beforeUnload)
  }
}
