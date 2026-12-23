import { status as httpStatus, type ApiProblem } from '@mira/contracts/http'
import { submitFiles } from '../files/file-transfer.ts'
import { confirmImpact } from './impact.ts'

type ActiveSession = { me: { id: string }; team: { id: string }; originals?: boolean }

export function createClient(session: () => ActiveSession | undefined) {
  async function api<T = any>(
    endpoint: string,
    params: unknown = {},
    identity = session()?.me.id,
    signal?: AbortSignal,
  ): Promise<T> {
    if (['start', 'login', 'register', 'state'].includes(endpoint) && params && typeof params === 'object')
      params = { ...params, skillView: 'index' }
    const initial = session()
    const bind = identity && !['oidc', 'login', 'start', 'register'].includes(endpoint)
    function checkScope() {
      if (!bind) return
      const current = session()
      if (identity !== current?.me.id) throw Error('登录账号已切换，请重新查看影响')
      if (initial?.team.id !== current.team.id) throw Error('团队已切换，请回到原团队重新查看影响')
    }

    async function send(body: unknown): Promise<T> {
      checkScope()
      const r = await fetch('/api/' + endpoint, {
        method: 'POST',
        ...(signal ? { signal } : {}),
        headers: { 'Content-Type': 'application/json', ...(bind ? { 'X-Mira-User': identity } : {}) },
        body: JSON.stringify(body),
      })
      const obj = (await r.json()) as ApiProblem & T
      if (r.status === httpStatus.conflict && obj.impactPreview) {
        checkScope()
        const impactLock = await confirmImpact(obj.impactPreview)
        return send({ ...(body as object), impactLock })
      }
      if (!r.ok)
        throw Object.assign(Error(obj.message || '操作失败，请稍后重试'), {
          status: r.status,
          code: obj.code,
        })
      return obj
    }

    if (identity && initial?.originals && params && typeof params === 'object') {
      checkScope()
      return submitFiles(endpoint, params, identity, send)
    }
    return send(params)
  }
  return api
}

// Before the first workspace is displayed the global session is still empty.
// Bind the read to the authenticated start result without rendering the default team.
export async function restoreWorkspace<T extends ActiveSession>(initial: T, team: string): Promise<T> {
  if (initial.team.id === team) return initial
  const read = createClient(() => initial)
  const selected = await read<T>('state', { team })
  if (selected.me.id !== initial.me.id || selected.team.id !== team)
    throw Error('账号或团队已变化，请重新登录后核对。')
  return selected
}
