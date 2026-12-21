import test, { type TestContext } from 'node:test'
import assert from 'node:assert/strict'
import { once } from 'node:events'
import { mkdtempSync, readdirSync, rmSync } from 'node:fs'
import { createServer, request, type Server } from 'node:http'
import type { AddressInfo } from 'node:net'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { setTimeout as delay } from 'node:timers/promises'
import { uid } from '../../../src/domain/core.ts'
import { egressApi } from '../../../src/modules/connections/egress.ts'
import { application } from '../../../src/bootstrap/http.ts'
import type { Generate } from '../../../src/modules/models/models.ts'
import { Store } from '../../../src/infrastructure/storage/store.ts'
import { nextStep, progressLabel } from '@mira/domain/business'
import { emptyConfig, type Action } from '@mira/domain/types'
import type { Link } from '@mira/contracts/agents'
import type { WorkItem, WorkList } from '@mira/domain/web'
import { allowDestination } from '../../../../../tests/fixtures/allow-destination.ts'

async function listen(server: Server) {
  server.listen(0, '127.0.0.1')
  await once(server, 'listening')
  return 'http://127.0.0.1:' + (server.address() as AddressInfo).port
}

const close = (server: Server) => new Promise<void>((done) => server.close(() => done()))

async function mira(file: string, generate: Generate, session?: ReturnType<Store['onboard']>) {
  const store = new Store(file, () => [
    { id: 'local', name: '虚构模型', provider: 'local', ready: true, context: 8192 },
  ])
  const actor = session || store.onboard()
  const user = actor.user,
    team = store.profile(user).teams[1].id
  const server = await application(store, { generate })
  const base = await listen(server)
  const act = (x: Action) => String(store.execute(user, { team, ...x }))
  const publish = (name: string, links: Link[] = []) => {
    const id = act({ op: 'agent.save', config: { ...emptyConfig('local'), name, prompt: name, links } })
    act({ op: 'agent.publish', id, rev: 1, audience: 'team', note: '本机联验' })
    return id
  }
  const post = async (path: string, data: object) => {
    const res = await fetch(base + '/api/' + path, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', Cookie: 'mira_session=' + actor.token, Origin: base },
      body: JSON.stringify({ team, ...data }),
      signal: AbortSignal.timeout(5000),
    })
    const result = await res.json()
    assert.equal(res.status, 200, result.message)
    return result
  }
  const stop = async () => {
    if (!server.listening) return
    await server.dispose()
    store.db.close()
  }
  return { store, actor, team, user, base, act, publish, post, stop }
}

async function peers(t: TestContext, fault: 'once' | 'offline' | 'lostReceipt') {
  const dir = mkdtempSync(join(tmpdir(), 'mira-a2a-peers-'))
  t.diagnostic('本次测试专属目录 ' + dir)
  const file = join(dir, 'caller.sqlite')
  let blocked = true
  const executions: string[] = []
  const peer = await mira(join(dir, 'peer.sqlite'), async ({ text, signal }) => {
    executions.push(text)
    while (blocked) await delay(20, undefined, { signal })
    return { text: '虚构订单复核通过', tokens: 8 }
  })
  const generate: Generate = async ({ system }) => ({
    text: system.includes('虚构订单复核通过') ? '已核实' : '未核实',
    tokens: 4,
  })
  let caller = await mira(file, generate)
  const endpoint = 'a2a/' + peer.team + '/' + peer.publish('订单复核员')
  const path = '/api/' + endpoint
  const key = uid()
  const calls: { method: string; id?: string; state: string; status: number }[] = []
  // This loopback proxy maps a test credential to a real peer session. The peer
  // serves the card and handles every RPC, including those whose replies we lose.
  const proxy = createServer(async (req, res) => {
    if (
      req.headers.authorization !== 'Bearer ' + key ||
      ![path, path + '/.well-known/agent-card.json'].includes(req.url || '')
    ) {
      res.writeHead(403).end()
      return
    }
    let raw = ''
    for await (const chunk of req) raw += chunk
    const rpc = raw && JSON.parse(raw)
    const outgoing = request(
      peer.base + req.url,
      {
        method: req.method,
        headers: {
          Host: req.headers.host!,
          Cookie: 'mira_session=' + peer.actor.token,
          'Content-Type': 'application/json',
        },
      },
      async (response) => {
        let data = ''
        response.setEncoding('utf8')
        for await (const chunk of response) data += chunk
        let status = response.statusCode!
        if (rpc) {
          const { result } = JSON.parse(data)
          const state = (result?.task || result)?.status?.state
          if (rpc.method === 'GetTask' && blocked && fault !== 'lostReceipt') {
            status = 503
            if (fault === 'once') blocked = false
          }
          if (rpc.method === 'CancelTask' && fault === 'lostReceipt') status = 503
          calls.push({ method: rpc.method, id: rpc.params.id, state, status })
        }
        res.writeHead(status, { 'Content-Type': 'application/json' }).end(status === 503 ? '' : data)
      },
    )
    outgoing.on('error', () => res.writeHead(502).end())
    outgoing.end(raw)
  })
  t.after(async () => {
    await caller.stop()
    await close(proxy)
    await peer.stop()
    assert.ok(
      readdirSync(dir).every((name) => /^(?:(caller|peer)\.sqlite(-wal|-shm)?|connectors\.key)$/.test(name)),
    )
    rmSync(dir, { recursive: true })
  })
  const url = (await listen(proxy)) + path
  const target = caller.act({ op: 'connector.save', kind: 'a2a', url, key, name: '本机复核服务' })
  const v = caller.store.registry.get(caller.team, target)!.at
  const agent = caller.publish('订单经办人', [{ id: target, v, brief: '核对订单' }])
  await allowDestination(
    (x) => egressApi(caller.store, caller.user, { team: caller.team, ...x }),
    target,
    'peer',
    [agent],
  )
  const { id, session } = await caller.post('jobs', { op: 'send', agent, v: 1, text: '虚构订单 901' })
  const jobs = (op: string, task?: string) => caller.post('jobs', { op, id, session, task })
  const read = async () => {
    const list: WorkList = await jobs('list')
    const item = list.items.find((i) => i.id === id)
    const summary = list.jobs.find((j) => j.id === id)
    assert.ok(item && summary)
    assert.equal(progressLabel(summary), progressLabel(item))
    return item
  }
  const wait = async (ok: (j: WorkItem) => boolean) => {
    const until = Date.now() + 10000
    for (;;) {
      const j = await read()
      assert.notEqual(j.status, 'error', j.error)
      if (ok(j)) return j
      assert.ok(Date.now() < until, '未达到预期状态 · ' + j.status + ' · ' + JSON.stringify(calls))
      await delay(30)
    }
  }
  const restart = async () => {
    await caller.stop()
    caller = await mira(file, generate, caller.actor)
    return read()
  }
  const checkPeer = async (remoteId: string, state: string) => {
    const { result } = await peer.post(endpoint, {
      jsonrpc: '2.0',
      id: 1,
      method: 'ListTasks',
    })
    assert.equal(result.totalSize, 1)
    assert.equal(result.tasks[0].id, remoteId)
    assert.equal(result.tasks[0].status.state, 'TASK_STATE_' + state)
    assert.equal(executions.length, 1)
    assert.match(executions[0], /虚构订单 901/)
    assert.equal(calls.filter((c) => c.method === 'SendMessage').length, 1)
    for (const c of calls) if (c.method !== 'SendMessage') assert.equal(c.id, remoteId)
  }
  return {
    calls,
    jobs,
    wait,
    restart,
    checkPeer,
    finish: () => {
      blocked = false
    },
  }
}

test('问题 07 · 两个 Mira 实例运行中查询一次 503，原号补查，接单一次且未取消', async (t) => {
  const f = await peers(t, 'once')
  const done = await f.wait((j) => j.status === 'done')
  assert.equal(done.answer, '已核实')
  await f.checkPeer(done.actions![0].remoteId!, 'COMPLETED')
  assert.deepEqual(
    f.calls.map((c) => c.method),
    ['SendMessage', 'GetTask', 'GetTask'],
  )
  assert.equal(f.calls[1].state, 'TASK_STATE_WORKING')
  assert.deepEqual(
    f.calls.map((c) => c.status),
    [200, 503, 200],
  )
})

test('问题 07 · 连续 503 后停止查询，重开 Mira 和 SQLite 后仅续查对端原任务', async (t) => {
  const f = await peers(t, 'offline')
  const paused = await f.wait((j) => j.status === 'paused')
  const remoteId = paused.actions![0].remoteId!
  assert.equal(progressLabel(paused), '等待续查')
  assert.match(nextStep(paused), /不会重复派单/)
  await f.checkPeer(remoteId, 'WORKING')
  assert.deepEqual(
    f.calls.map((c) => c.status),
    [200, 503, 503, 503],
  )
  const restored = await f.restart()
  assert.equal(restored.status, 'paused')
  assert.equal(restored.actions![0].remoteId, remoteId)
  assert.equal(f.calls.length, 4)
  f.finish()
  await f.jobs('resume')
  const done = await f.wait((j) => j.status === 'done')
  assert.equal(done.answer, '已核实')
  await f.checkPeer(remoteId, 'COMPLETED')
  assert.deepEqual(
    f.calls.map((c) => c.method),
    ['SendMessage', 'GetTask', 'GetTask', 'GetTask', 'GetTask'],
  )
})

test('产品 01 / 问题 07 · 对端取消回执丢失，重开后仍待确认，按原号查到已取消', async (t) => {
  const f = await peers(t, 'lostReceipt')
  const running = await f.wait((j) => j.actions?.[0]?.remoteStatus === 'WORKING')
  const { id: task, remoteId } = running.actions![0]
  await f.checkPeer(remoteId!, 'WORKING')
  await f.jobs('cancel')
  await f.wait((j) => f.calls.some((c) => c.method === 'CancelTask') && progressLabel(j) === '取消待确认')
  const pending = await f.restart()
  await f.checkPeer(remoteId!, 'CANCELED')
  assert.equal(progressLabel(pending), '取消待确认')
  assert.doesNotMatch(pending.error!, /已取消/)
  assert.match(nextStep(pending), /核对远端取消状态/)
  assert.equal((await f.jobs('task', task)).status.state, 'TASK_STATE_WORKING')
  await f.jobs('verifyCancel', task)
  const confirmed = await f.wait((j) => j.actions?.[0]?.status === 'cancelled')
  assert.equal(confirmed.error, '已取消')
  assert.equal((await f.jobs('task', task)).status.state, 'TASK_STATE_CANCELED')
  assert.equal(f.calls[2].state, 'TASK_STATE_CANCELED')
  assert.equal(f.calls[3].state, 'TASK_STATE_CANCELED')
  assert.deepEqual(
    f.calls.map((c) => c.method),
    ['SendMessage', 'GetTask', 'CancelTask', 'GetTask'],
  )
  assert.deepEqual(
    f.calls.map((c) => c.status),
    [200, 200, 503, 200],
  )
  await f.checkPeer(remoteId!, 'CANCELED')
})
