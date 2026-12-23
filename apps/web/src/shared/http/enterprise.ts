import type { State } from '@mira/domain/types'

type Input = Record<string, unknown>
type Post = <T>(endpoint: string, params: Input, identity: string, signal: AbortSignal) => Promise<T>

// Bind each mounted view to the workspace that created it. A late response must
// never populate a different user's view, even when team ids are identical.
export function enterpriseClient(session: () => State | undefined, post: Post) {
  const initial = session(),
    enterprise = initial?.enterprise
  const controller = new AbortController()
  const user = initial?.me.id,
    team = initial?.team.id,
    role = initial?.role
  const scope = enterprise?.enabled ? enterprise.scope : undefined
  function verify() {
    const now = session()
    if (
      controller.signal.aborted ||
      !now?.enterprise?.enabled ||
      now.enterprise.scope !== scope ||
      now.team.id !== team ||
      now.role !== role ||
      now.me.id !== user
    )
      throw new Error('工作空间授权已变化，请重新打开页面。')
  }
  async function request<T>(route: string, body: Input = {}, signal?: AbortSignal): Promise<T> {
    verify()
    const stop = signal ? AbortSignal.any([controller.signal, signal]) : controller.signal
    stop.throwIfAborted()
    try {
      const value = initial?.authorization
        ? await post<T>('v1/' + route, body, user!, stop)
        : await post<T>('enterprise', { team, scope, route, body }, user!, stop)
      stop.throwIfAborted()
      verify()
      return value
    } catch (e) {
      stop.throwIfAborted()
      verify()
      if (e instanceof TypeError)
        throw Object.assign(new Error('工作台连接中断，请检查网络或稍后刷新。'), { status: 503 })
      throw e
    }
  }
  return { request, close: () => controller.abort() }
}
