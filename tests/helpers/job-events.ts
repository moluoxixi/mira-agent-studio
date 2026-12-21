import assert from 'node:assert/strict'
import type { TestContext } from 'node:test'
import { once } from 'node:events'
import type { AddressInfo } from 'node:net'
import { Store } from '../../apps/api/src/infrastructure/storage/store.ts'
import { application } from '../../apps/api/src/bootstrap/http.ts'
import { emptyConfig } from '@mira/domain/types'
import type { EventPage } from '@mira/contracts/jobs/events'
import type { WorkItem } from '@mira/domain/web'

export const models = () => [
  { id: 'local', name: '本机', context: 4096, provider: 'local' as const, ready: true },
]
export async function setup(t: TestContext, file = ':memory:') {
  const s = new Store(file, models)
  const actor = s.onboard()
  const team = s.profile(actor.user).teams[1].id
  const id = s.execute(actor.user, {
    team,
    op: 'agent.save',
    config: { ...emptyConfig('local'), name: '进度联测', prompt: '请回答' },
  }) as string
  s.execute(actor.user, { team, op: 'agent.publish', id, rev: 1, note: '', audience: 'team' })
  let count = 0
  let resolve!: () => void
  const promise = new Promise<void>((done) => {
    resolve = done
  })
  const gate = { resolve, promise }
  const server = await application(s, {
    generate: async (g) => {
      count++
      g.emit('文稿开头')
      await gate.promise
      g.emit('仅本人可见')
      return { text: '文稿开头仅本人可见', tokens: 17 }
    },
  })
  server.listen(0, '127.0.0.1')
  await once(server, 'listening')
  const base = 'http://127.0.0.1:' + (server.address() as AddressInfo).port
  const cookie = 'mira_session=' + actor.token
  const post = (params: object) =>
    fetch(base + '/api/jobs', {
      method: 'POST',
      headers: { Origin: base, 'Content-Type': 'application/json', Cookie: cookie },
      body: JSON.stringify({ team, ...params }),
    })
  const send = async (extra: object = {}) => {
    const response = await post({ op: 'send', v: 1, agent: id, text: '机密问题', nonce: 'test1', ...extra })
    assert.equal(response.status, 200)
    return response.json() as Promise<{ id: string; session: string }>
  }
  const get = (job: string, query = '', headers: Record<string, string> = {}, scope = team) =>
    fetch(base + '/api/jobs/' + scope + '/' + job + '/events' + query, {
      headers: { Cookie: cookie, ...headers },
      signal: AbortSignal.timeout(6000),
    })
  const stream = (job: string, query = '', headers: Record<string, string> = {}) =>
    get(job, query, { Accept: 'text/event-stream', ...headers })
  const page = async (job: string, q = '') => (await (await get(job, q)).json()) as EventPage
  const read = (job: string) =>
    JSON.parse(String(s.db.prepare('SELECT body FROM jobs WHERE id=?').get(job)?.body)) as WorkItem
  let closed = false
  const close = async () => {
    if (closed) return
    closed = true
    gate.resolve()
    await server.dispose()
    s.db.close()
  }
  t.after(close)
  return {
    s,
    base,
    cookie,
    team,
    id,
    actor,
    server,
    post,
    send,
    get,
    stream,
    page,
    read,
    close,
    finish: gate.resolve,
    count: () => count,
  }
}
