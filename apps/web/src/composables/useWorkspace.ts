import type { State, Action } from '@mira/domain/types'
import { data, state, team, gate, sso, enterpriseOnly, localEntry } from './useSession'
import { ui, toast, attempt } from './useUi'
import { routeTeam, go, leave, page } from '../router/navigation'
import { api } from '../utils/request/session'
import { restoreWorkspace } from '../utils/request/client'
import { now } from '../utils/time'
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

export function watchWorkspace() {
  document.addEventListener('visibilitychange', syncWorkspace)
  const timer = window.setInterval(() => {
    now.value = Date.now()
    void syncWorkspace()
  }, 20000)
  return () => {
    window.clearInterval(timer)
    document.removeEventListener('visibilitychange', syncWorkspace)
  }
}
