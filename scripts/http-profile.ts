// Apply this same driver to both checkouts. No .env, external model or production data.
import assert from 'node:assert/strict'
import { once } from 'node:events'
import type { AddressInfo } from 'node:net'
import { setTimeout as delay } from 'node:timers/promises'
import { application } from '../apps/api/src/bootstrap/http.ts'
import { Store } from '../apps/api/src/infrastructure/storage/store.ts'
import { emptyConfig, type State } from '@mira/domain/types'

const store = new Store(':memory:', () => [
  { id: 'local', name: 'fixture', provider: 'local', context: 8192, ready: true },
])
const server = await application(store, {
  generate: async ({ emit }) => {
    await delay(5)
    emit('OK')
    return { text: 'OK', tokens: 1 }
  },
})
server.listen(0, '127.0.0.1')
await once(server, 'listening')
try {
  const base = 'http://127.0.0.1:' + (server.address() as AddressInfo).port
  let session = ''
  const request = (
    path: string,
    input: unknown = {},
    cookie = session,
    headers: Record<string, string> = {},
  ) =>
    fetch(base + '/api/' + path, {
      method: 'POST',
      headers: { Origin: base, Cookie: cookie, 'Content-Type': 'application/json', ...headers },
      body: JSON.stringify(input),
    })
  const contract: unknown[] = []
  async function record(name: string, res: Response, status: number) {
    assert.equal(res.status, status, name)
    const body = await res.json()
    contract.push([
      name,
      status,
      res.headers.get('content-type'),
      res.headers.get('cache-control'),
      res.headers.get('set-cookie')?.replace(/^([^=]+)=[^;]+/, '$1=*'),
      status === 200 ? Object.keys(body).sort() : body,
    ])
    return body
  }
  await record('no-session', await request('state'), 401)
  const first = await request('start')
  session = first.headers.get('set-cookie')!.split(';')[0]
  const state: State = await record('start', first, 200)
  const team = state.me.teams[1].id
  const stranger = store.onboard()
  await record('forbidden', await request('state', { team }, 'mira_session=' + stranger.token), 403)
  await record(
    'account-switched',
    await request('state', { team }, session, { 'X-Mira-User': stranger.user }),
    409,
  )
  await record(
    'wrong-origin',
    await request('state', { team }, session, { Origin: 'http://localhost:1' }),
    403,
  )
  await record('json-array', await request('state', []), 400)
  await record('not-json', await request('state', {}, session, { 'Content-Type': 'text/plain' }), 415)
  await record('method', await fetch(base + '/api/state'), 405)
  await record('missing', await request('unknown'), 404)
  const action = (args: object) => request('action', { team, ...args })
  const { result: id } = await record(
    'save',
    await action({ op: 'agent.save', config: { ...emptyConfig('local'), name: '回归', prompt: '返回 OK' } }),
    200,
  )
  await record('publish', await action({ op: 'agent.publish', id, rev: 1, note: '', audience: 'team' }), 200)
  assert.equal(
    (
      await action({
        op: 'quota.save',
        scope: 'member',
        id: state.me.id,
        concurrent: 2,
        calls: 0,
        tokens: 0,
        cost: 0,
        rpm: 0,
      })
    ).status,
    200,
  )
  const reads = [
    ['state', { team }],
    ['sync', { team, stamp: state.stamp }],
    ['jobs', { team, op: 'list' }],
    ['cards', { team }],
    ['catalog', { team }],
  ] as const
  for (const [path, body] of reads) await record(path, await request(path, body), 200)
  async function load(count: number, concurrency: number, stream = false) {
    const latencies: number[] = [],
      firstEvent: number[] = []
    const begin = performance.now()
    await Promise.all(
      Array.from({ length: concurrency }, async (_, worker) => {
        for (let n = worker; n < count; n += concurrency) {
          const t = performance.now()
          if (stream) {
            const res = await request('run', { team, id, rev: 1, mode: 'live', text: '验证' })
            assert.equal(res.status, 200)
            const reader = res.body!.getReader()
            const decoder = new TextDecoder()
            let data = '',
              started = false
            for (;;) {
              const next = await reader.read()
              if (next.done) break
              data += decoder.decode(next.value, { stream: true })
              if (!started && data.includes('\n')) {
                firstEvent.push(performance.now() - t)
                started = true
              }
            }
            assert.deepEqual(
              data
                .trim()
                .split('\n')
                .map((line) => JSON.parse(line).type)
                .filter((type) => type !== 'queued'),
              ['start', 'context', 'text', 'done'],
            )
          } else {
            const [path, input] = reads[n % reads.length]
            const res = await request(path, input)
            assert.equal(res.status, 200)
            await res.arrayBuffer()
          }
          latencies.push(performance.now() - t)
        }
      }),
    )
    const p95 = (a: number[]) => Number(a.sort((x, y) => x - y)[Math.ceil(a.length * 0.95) - 1].toFixed(2))
    return {
      count,
      concurrency,
      rps: Math.round((count * 1000) / (performance.now() - begin)),
      p95ms: p95(latencies),
      firstP95ms: stream ? p95(firstEvent) : undefined,
    }
  }
  await load(100, 8)
  const read = await load(1000, 8)
  const run = await load(60, 2, true)
  await record('logout', await request('logout'), 200)
  await record('expired', await request('state'), 401)
  console.log(
    JSON.stringify({ contract, read, run, peakRssMiB: Math.round(process.resourceUsage().maxRSS / 1024) }),
  )
} finally {
  await new Promise<void>((resolve) => server.close(() => resolve()))
  await server.closeWorker()
  store.db.close()
}
