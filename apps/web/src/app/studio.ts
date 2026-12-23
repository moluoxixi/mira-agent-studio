import { ui, toast, show, close } from '../shared/ui/state'
import { createClient, restoreWorkspace } from '../shared/http/client'
import { enterpriseClient } from '../shared/http/enterprise'
import { computed, ref, shallowRef, onScopeDispose } from 'vue'
import { canPublish, isEditor, type State, type Agent, type Action } from '@mira/domain/types'
export const data = shallowRef<State>()
export const sso = ref(false)
export const enterpriseOnly = ref(false)
export const localEntry = ref(false)
export const gate = ref<'' | 'login' | 'join'>('')
export const state = computed(() => data.value!)
export const team = computed(() => state.value.team)
export const admin = computed(() => state.value.role === 'owner')
export const edit = computed(() => isEditor(state.value.role))
export const publish = computed(() => canPublish(state.value.role))
export const current = ref(location.hash.slice(1) || 'home')
export const page = computed(() => current.value.split('/')[0])
export const routeTeam = computed(() =>
  ['edit', 'use', 'chat', 'staff', 'runs', 'logs'].includes(page.value) ? current.value.split('/')[2] : '',
)
export const active = computed(() => team.value.agents.find((a) => a.id === current.value.split('/')[1]))
export { ui, toast, show, close } from '../shared/ui/state'
export function confirmAction(
  title: string,
  description: string,
  action: () => unknown,
  label = '确定',
  danger = false,
) {
  show('confirm', { title, description, action, label, danger })
}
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
window.addEventListener('hashchange', () => {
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
})
window.addEventListener('beforeunload', (e) => {
  if (ui.dirty || ui.skillDirty || ui.mcpDirty) {
    e.preventDefault()
    e.returnValue = true
  }
})
export const api = createClient(() => data.value)
export function useEnterprise() {
  const client = enterpriseClient(() => data.value, api)
  onScopeDispose(client.close)
  return client.request
}
export async function attempt<T>(fn: () => Promise<T>, { background = false } = {}): Promise<T | undefined> {
  if (!background) ui.pending++
  try {
    return await fn()
  } catch (e) {
    toast(e instanceof Error ? e.message : '无法连接服务，请稍后重试', true)
  } finally {
    if (!background) ui.pending--
  }
}
let seq = 0
function acceptWorkspace(workspace: State) {
  if (workspace.authorization) {
    workspace.enterprise = {
      enabled: true,
      label: workspace.authorization.tenant,
      scope: [workspace.authorization.tenant, workspace.me.id, workspace.stamp].join('/'),
    }
  }
  data.value = workspace
  if (workspace.me.login) localStorage.miraSignIn = '1'
}
export async function refresh(id?: string) {
  const n = ++seq
  const response = await api<State>('state', { team: id || data.value?.team.id })
  if (n === seq) acceptWorkspace(response)
}
export async function init() {
  ui.fatal = ''
  const n = ++seq
  try {
    const initial = await api<
      State | { gate: 'login' | 'join'; sso?: boolean; local?: boolean; enterpriseOnly?: boolean }
    >('start', {
      signIn: localStorage.miraSignIn === '1',
    })
    if (n !== seq) return
    if ('gate' in initial) {
      data.value = undefined
      enterpriseOnly.value = !!initial.enterpriseOnly
      sso.value = !!initial.sso
      localEntry.value = !!initial.local
      gate.value = initial.gate
      return
    }
    const last = localStorage.miraTeam
    const id = initial.authorization
      ? initial.team.id
      : routeTeam.value || initial.me.teams.find((t) => t.id === last)?.id || initial.team.id
    const selected = await restoreWorkspace(initial, id)
    if (n !== seq) return
    acceptWorkspace(selected)
    gate.value = ''
    localStorage.miraTeam = id
  } catch (e) {
    if (n === seq) ui.fatal = e instanceof Error ? e.message : '加载失败'
  }
}
export async function act(input: Action, success?: string, onConflict?: () => Promise<void>) {
  return attempt(async () => {
    const id = team.value.id,
      actor = state.value.me.id
    const current = () => data.value?.me.id === actor && data.value.team.id === id
    let response
    try {
      response = await api('action', { ...input, team: id })
    } catch (e) {
      if (!current()) return
      if (onConflict && [404, 409].includes((e as { status: number }).status)) {
        await onConflict()
        return
      }
      throw e
    }
    if (!current()) return
    await refresh(id)
    if (!current()) return
    if (success) toast(success)
    return response.result ?? true
  })
}
export async function switchTeam(id: string) {
  if (!leave()) return
  await attempt(async () => {
    await refresh(id)
    localStorage.miraTeam = id
    go('home', true)
  })
}
export const dateTime = (time: number) =>
  new Intl.DateTimeFormat('zh-CN', {
    year: 'numeric',
    month: '2-digit',
    day: '2-digit',
    hour: '2-digit',
    minute: '2-digit',
    hourCycle: 'h23',
  }).format(time)
export const now = ref(Date.now())
let syncing = false
// Pick up publications and approvals from other browsers without replacing an open form.
async function syncWorkspace() {
  const snapshot = data.value
  const idle = () =>
    snapshot === data.value &&
    !ui.pending &&
    !ui.fatal &&
    !ui.dirty &&
    !ui.dialog &&
    !ui.modalCount &&
    !document.hidden &&
    !['edit', 'use', 'models', 'team', 'connections', 'environments', 'platform'].includes(page.value)
  if (!snapshot || syncing || !idle()) return
  syncing = true
  try {
    const { changed } = await api<{ changed: boolean }>('sync', {
      team: snapshot.team.id,
      stamp: snapshot.stamp,
    })
    if (changed && idle()) await refresh(snapshot.team.id)
  } catch (error) {
    const err = error as Error & { status?: number }
    if (idle() && [401, 403, 409].includes(err.status || 0)) {
      if (snapshot.authorization) {
        data.value = undefined
        enterpriseOnly.value = true
        sso.value = true
        gate.value = 'login'
        go('home', true)
      } else ui.fatal = err.message
    }
  } finally {
    syncing = false
  }
}
document.addEventListener('visibilitychange', () => void syncWorkspace())
window.setInterval(() => {
  now.value = Date.now()
  void syncWorkspace()
}, 20000)
export function ago(time: number) {
  const d = (now.value - time) / 60000
  if (d < 1) return '刚刚'
  if (d < 60) return Math.floor(d) + ' 分钟前'
  if (d < 1440) return Math.floor(d / 60) + ' 小时前'
  if (d < 1440 * 7) return Math.floor(d / 1440) + ' 天前'
  return dateTime(time).split(' ')[0]
}
export const member = (id: string) => team.value.members.find((m) => m.id === id)?.name || '团队成员'
export const modelName = (id: string) => state.value.providers.find((m) => m.id === id)?.name || '模型未连接'
export function clone<T>(obj: T): T {
  return JSON.parse(JSON.stringify(obj))
}
export function duplicate(agent: Agent) {
  ui.copy = { ...clone(agent.draft), name: agent.draft.name.slice(0, 30) + ' 副本' }
  go('edit/new')
}
export async function intoClipboard(text: string) {
  try {
    await navigator.clipboard.writeText(text)
    toast('已复制到剪贴板')
  } catch {
    toast('复制失败，请手动选择文字复制', true)
  }
}
export const publishedLink = (agent: Agent) => location.origin + '/#chat/' + agent.id + '/' + team.value.id
