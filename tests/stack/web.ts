import { setTimeout as wait } from 'node:timers/promises'
import assert from 'node:assert/strict'
import { join } from 'node:path'
import { application } from '../../apps/api/src/bootstrap/http.ts'
import { openQueue, closeStorage } from '../../apps/api/src/infrastructure/storage/storage.ts'
import { Store } from '../../apps/api/src/infrastructure/storage/store.ts'
import { unload, type Generate } from '../../apps/api/src/modules/models/models.ts'
import { pendingJob, type WorkList } from '@mira/domain/web'
import type { State } from '@mira/domain/types'
import { type Lab, listen, until } from './engine.ts'

export type Actor = { user: string; token: string }
export async function launch(
  lab: Lab,
  options: {
    inviteOnly?: boolean
    origin?: string
    generate?: Generate
    db?: Store
    admin?: Actor
    bao?: boolean
  } = {},
) {
  const db = options.db || new Store(join(lab.root, 'mira.sqlite'))
  const admin = options.admin || db.onboard()
  const pool = lab.sandbox()
  const dispatcher = await openQueue()
  const web = await application(db, { ...options, sandbox: pool, dispatcher })
  const local = await listen(web)
  const base = options.origin || local
  let stopped: Promise<void> | undefined
  const stop = () =>
    (stopped ??= (async () => {
      await web.dispose()
      await unload()
      await pool.shutdown()
      await closeStorage(db)
    })())
  lab.after(stop)
  const api = (team: string, actor: Actor = admin) => apiFor(base, team, actor)
  return { base, local, db, pool, admin, stop, dispatcher, team: db.profile(admin.user).teams[0].id, api }
}

export function apiFor(base: string, team: string, actor: Actor) {
  const cookie = base.startsWith('https:') ? '__Host-mira_session' : 'mira_session'

  async function call(
    path: string,
    body: object = {},
    expected = 200,
    retry?: 'retry-admission',
  ): Promise<any> {
    const response = await fetch(base + '/api/' + path, {
      method: 'POST',
      headers: {
        Origin: base,
        'Content-Type': 'application/json',
        Cookie: cookie + '=' + actor.token,
        'X-Mira-User': actor.user,
      },
      body: JSON.stringify({ team, ...body }),
      signal: AbortSignal.timeout(90000),
    })
    const result = await response.json()
    // Before the controller runs the admission guard may reject a heavy
    // request. Only retry that exact response once, retaining the job nonce
    // or the knowledge switch's original revision and timestamp.
    if (
      retry === 'retry-admission' &&
      expected !== 503 &&
      response.status === 503 &&
      result?.message === '服务繁忙，请稍后重试' &&
      response.headers.get('retry-after') === '5' &&
      'op' in body &&
      ((path === 'jobs' &&
        body.op === 'send' &&
        'nonce' in body &&
        typeof body.nonce === 'string' &&
        body.nonce.trim()) ||
        (path === 'knowledge' &&
          body.op === 'switch' &&
          'at' in body &&
          typeof body.at === 'number' &&
          'revision' in body &&
          typeof body.revision === 'number' &&
          'indexAt' in body &&
          typeof body.indexAt === 'number'))
    ) {
      console.log(path + ' 尚未受理，按 Retry-After 等待 5 秒，保留原请求参数复核一次')
      await wait(5000)
      return call(path, body, expected)
    }
    if (
      expected === 200 &&
      response.status === 409 &&
      result.impactPreview &&
      !Object.hasOwn(body, 'impactLock')
    ) {
      assert.ok(result.impactPreview.lock && Array.isArray(result.impactPreview.items))
      return call(path, { ...body, impactLock: result.impactPreview.lock }, expected)
    }
    assert.equal(response.status, expected, path + ' · ' + (result.message || '响应异常'))
    return result
  }
  const act = async (body: object) => (await call('action', body)).result as string
  const state = async (): Promise<State> => call('state')
  async function grant(source: string, approval = false) {
    const id = await act({ op: 'service.add', source })
    const s = (await state()).team.services.find((x) => x.id === id)!
    assert.deepEqual(s.allowed, [])
    assert.ok(s.capabilities.length)
    const caps = s.capabilities.map((c) => c.id)
    await act({ op: 'service.update', id, at: s.at, enabled: true, allowed: caps, approval })
    return { id, caps }
  }
  const job = async (task: { id: string; session: string }) =>
    until(
      '执行任务',
      async () => {
        const list: WorkList = await call('jobs', { op: 'list', session: task.session })
        const item = list.items.find((i) => i.id === task.id)
        return item && !pendingJob(item.status) ? item : undefined
      },
      155000,
      250,
    )
  return { call, act, state, grant, job }
}
