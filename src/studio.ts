import { submitFiles } from './file-transfer'
import { confirmImpact } from '../shared/impact'
import { computed, reactive, ref, shallowRef } from 'vue'
import { canPublish, isEditor, type State, type Agent, type Action, type AgentConfig } from '../shared/types'
export const data = shallowRef<State>()
export const sso = ref(false)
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
export const ui = reactive({
  fatal: '',
  dialog: '',
  payload: null as any,
  compact: localStorage.miraCompact === 'true',
  mobile: false,
  dirty: false,
  modalCount: 0,
  pending: 0,
  toast: '',
  error: false,
  copy: null as AgentConfig | null,
  editorKey: 0,
  layout: localStorage.miraLayout || 'grid',
})
let timer: number
export function toast(msg: string, error = false) {
  ui.toast = msg
  ui.error = error
  clearTimeout(timer)
  timer = window.setTimeout(
    () => {
      ui.toast = ''
    },
    error ? 5000 : 2500,
  )
}
export function show(dialog: string, payload?: unknown) {
  ui.payload = payload
  ui.dialog = dialog
}
export function close() {
  ui.dialog = ''
  ui.payload = null
}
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
  return !ui.dirty || window.confirm('当前草稿尚未保存，确定放弃本次修改吗？')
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
  if (ui.dirty) {
    e.preventDefault()
    e.returnValue = true
  }
})
export async function api<T = any>(
  endpoint: string,
  params: unknown = {},
  identity = data.value?.me.id,
): Promise<T> {
  if (identity && data.value?.originals && params && typeof params === 'object')
    return submitFiles(endpoint, params, identity, (body) => sendJson<T>(endpoint, body, identity))
  return sendJson<T>(endpoint, params, identity)
}
async function sendJson<T>(endpoint: string, params: unknown, identity?: string): Promise<T> {
  const bind = identity && !['oidc', 'login', 'start', 'register'].includes(endpoint)
  const r = await fetch('/api/' + endpoint, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json', ...(bind ? { 'X-Mira-User': identity } : {}) },
    body: JSON.stringify(params),
  })
  const obj = await r.json()
  if (r.status === 409 && obj.impactPreview) {
    const impactLock = await confirmImpact(obj.impactPreview)
    if (identity !== data.value?.me.id) throw new Error('登录账号已切换，请重新查看影响')
    return sendJson<T>(endpoint, { ...(params as object), impactLock }, identity)
  }
  if (!r.ok) throw Object.assign(Error(obj.message || '操作失败，请稍后重试'), { status: r.status })
  return obj
}
export async function attempt<T>(fn: () => Promise<T>): Promise<T | undefined> {
  ui.pending++
  try {
    return await fn()
  } catch (e) {
    toast(e instanceof Error ? e.message : '无法连接服务，请稍后重试', true)
  } finally {
    ui.pending--
  }
}
let seq = 0
function acceptWorkspace(workspace: State) {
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
    const initial = await api<State | { gate: 'login' | 'join'; sso?: boolean; local?: boolean }>('start', {
      signIn: localStorage.miraSignIn === '1',
    })
    if (n !== seq) return
    if ('gate' in initial) {
      data.value = undefined
      sso.value = !!initial.sso
      localEntry.value = !!initial.local
      gate.value = initial.gate
      return
    }
    const last = localStorage.miraTeam
    const id = routeTeam.value || initial.me.teams.find((t) => t.id === last)?.id || initial.team.id
    const selected = id === initial.team.id ? initial : await api<State>('state', { team: id }, initial.me.id)
    if (n !== seq) return
    acceptWorkspace(selected)
    gate.value = ''
    localStorage.miraTeam = id
  } catch (e) {
    ui.fatal = e instanceof Error ? e.message : '加载失败'
  }
}
export async function act(input: Action, success?: string, onConflict?: () => Promise<void>) {
  return attempt(async () => {
    const id = team.value.id
    let response
    try {
      response = await api('action', { ...input, team: id })
    } catch (e) {
      if (onConflict && [404, 409].includes((e as { status: number }).status)) {
        await onConflict()
        return
      }
      throw e
    }
    if (id === team.value.id) await refresh()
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
    !['edit', 'use', 'models', 'team', 'connections', 'platform'].includes(page.value)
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
    if (idle() && [401, 403, 409].includes(err.status || 0)) ui.fatal = err.message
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
