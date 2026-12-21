// A repeatable local soak test. No .env, business database, model or external recipients.
import assert from 'node:assert/strict'
import { once } from 'node:events'
import type { AddressInfo } from 'node:net'
import { setTimeout as delay } from 'node:timers/promises'
import { application } from '../apps/api/src/bootstrap/http.ts'
import { Store } from '../apps/api/src/infrastructure/storage/store.ts'
import { emptyConfig } from '@mira/domain/types'
import type { JobEvent } from '@mira/contracts/jobs/events'

const groups = 5,
  perTeam = 7,
  changes = 1500
const clients = perTeam * groups
const store = new Store(':memory:', () => [
  { id: 'local', provider: 'local', name: '订阅联测', ready: true, context: 4096 },
])
const server = await application(store, { generate: async () => assert.fail('定时事项不应执行') })
server.listen(0, '127.0.0.1')
await once(server, 'listening')
const base = 'http://127.0.0.1:' + (server.address() as AddressInfo).port
const stop = new AbortController()
const signal = AbortSignal.any([stop.signal, AbortSignal.timeout(600000)])
const started = Date.now(),
  due = started + 3600000
let readings = 0,
  reconnects = 0,
  ready = 0
const streams: Promise<void>[] = []
async function create() {
  const actor = store.onboard()
  const team = store.profile(actor.user).teams[1].id
  const agent = store.execute(actor.user, {
    team,
    op: 'agent.save',
    config: { ...emptyConfig('local'), name: '联测', prompt: '测试' },
  })
  store.execute(actor.user, { team, op: 'agent.publish', id: agent, rev: 1, note: '', audience: 'team' })
  const headers = { Cookie: 'mira_session=' + actor.token, Origin: base }
  const post = async (params: object) => {
    const res = await fetch(base + '/api/jobs', {
      method: 'POST',
      headers: { ...headers, 'Content-Type': 'application/json' },
      body: JSON.stringify({ team, ...params }),
      signal,
    })
    assert.equal(res.status, 200)
    return res.json()
  }
  const { id } = (await post({ op: 'send', v: 1, agent, text: '定时联测', due, nonce: 'init' })) as {
    id: string
  }
  return { team, id, headers, post }
}
type Task = Awaited<ReturnType<typeof create>>
async function observe({ team, id, headers }: Task, slot: number) {
  let after = 0
  for (;;) {
    const stream = await fetch(base + '/api/jobs/' + team + '/' + id + '/events?limit=13', {
      headers: { ...headers, Accept: 'text/event-stream', 'Last-Event-ID': String(after) },
      signal,
    })
    assert.equal(stream.status, 200)
    if (!after) ready++
    else reconnects++
    const reader = stream.body!.pipeThrough(new TextDecoderStream()).getReader()
    let buffer = '',
      reconnect = false
    try {
      while (!reconnect) {
        const { value, done } = await reader.read()
        assert.ok(!done, '订阅意外结束')
        buffer += value
        const frames = buffer.split('\n\n')
        buffer = frames.pop()!
        for (const part of frames) {
          assert.doesNotMatch(part, /event: reset|event: revoked/)
          if (part.includes('event: end\n')) {
            assert.equal(after, changes + 3)
            return
          }
          if (!part.includes('event: job\n')) continue
          const event = JSON.parse(part.split('data: ')[1]) as JobEvent
          assert.equal(event.job, id)
          assert.equal(event.seq, after + 1)
          assert.equal(event.id, id + '.' + event.seq)
          after = event.seq
          readings++
          if (after % 197 === slot * 9 + 44) {
            reconnect = true
            break
          }
        }
      }
    } finally {
      await reader.cancel().catch(() => {})
    }
    await delay(160 + slot * 45, undefined, { signal })
  }
}
try {
  const tasks: Task[] = []
  for (let i = 0; i < groups; i++) {
    const task = await create()
    tasks.push(task)
    for (let j = 0; j < perTeam; j++) streams.push(observe(task, j).catch((e) => stop.abort(e)))
  }
  while (ready < clients) await delay(5, undefined, { signal })
  for (let i = 1; i <= changes; i++) {
    await Promise.all(tasks.map(({ post, id }) => post({ op: 'reschedule', id, due: due + i * 1000 })))
    if (i % 150 === 0)
      console.log(
        JSON.stringify({
          step: i,
          readings,
          reconnects,
          heapMiB: Math.round(process.memoryUsage().heapUsed / 1024 / 1024),
        }),
      )
    await delay(200, undefined, { signal })
  }
  for (const { post, id } of tasks) await post({ op: 'cancel', id })
  await Promise.all(streams)
  signal.throwIfAborted()
  assert.equal(readings, clients * (changes + 3))
  assert.equal(reconnects, clients * 8)
  for (const { team, id } of tasks) {
    const row = store.db
      .prepare('SELECT count(*) n,min(seq) first,max(seq) last FROM jobEvents WHERE team=? AND job=?')
      .get(team, id)!
    assert.deepEqual([row.n, row.first, row.last], [512, changes + 4 - 512, changes + 3])
  }
  console.log(
    JSON.stringify({
      passed: true,
      clients,
      groups,
      changesPerTask: changes,
      seconds: (Date.now() - started) / 1000,
      readings,
      reconnects,
      retainedPerTask: 512,
    }),
  )
} catch (e) {
  throw stop.signal.reason ?? e
} finally {
  stop.abort()
  await Promise.allSettled(streams)
  await server.dispose()
  store.db.close()
}
