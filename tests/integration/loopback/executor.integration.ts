import assert from 'node:assert/strict'
import test, { type TestContext } from 'node:test'
import { once } from 'node:events'
import { createServer } from 'node:https'
import { getCACertificates, setDefaultCACertificates } from 'node:tls'
import { certificate } from '../../fixtures/loopback-tls.ts'
import type { AddressInfo } from 'node:net'
import { mkdtempSync, rmSync, readFileSync, readdirSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { digest, uid } from '@mira/runner/guards'
import { createWorkerService } from '../../../apps/executor/src/transport/worker-service.ts'
import { RemoteRunner, workerCall } from '@mira/runner/remote'
import { mac, signed, target, type RunSpec } from '@mira/runner/worker-wire'
import { runtimeVersion, standardEnvironment } from '@mira/domain/execution'
import type { Run } from '@mira/domain/types'
import type { Generate } from '@mira/runner/ports'
import type { Sandboxes } from '@mira/runner/sandbox'
import type { Command } from '@mira/runner/runtime-protocol'

const image = 'sha256:' + digest('mock-worker')
function temp(t: TestContext) {
  const path = mkdtempSync(join(tmpdir(), 'mira-node-'))
  t.after(() => rmSync(path, { recursive: true, force: true }))
  return path
}
const input: Parameters<Generate>[0] = {
  signal: AbortSignal.timeout(60000),
  text: '内部采购计划',
  history: [],
  system: '仅供内部阅读',
  emit: () => {},
  model: { id: 'test', name: 'test', provider: 'local', ready: true, context: 4096 },
}
async function node(t: TestContext, name = 'alpha') {
  const dir = temp(t)
  let opened = 0,
    closed = 0,
    steps = 0,
    fail = false,
    recycled = true
  const pool: Pick<Sandboxes, 'info' | 'health' | 'open' | 'shutdown' | 'cleanupOld'> = {
    info: () => ({ mode: 'docker', active: opened - closed, limit: 3, online: true }),
    health: async () => {},
    cleanupOld: async () => recycled,
    shutdown: async () => {},
    open: async (run, signal, _r, _p, profile = standardEnvironment) => {
      opened++
      let n = 0
      run.isolation = {
        image,
        worker: digest(run.id).slice(0, 16),
        receipt: digest(uid()).slice(0, 24),
        provider: 'docker',
        policyChecked: true,
        state: 'active',
      }
      return {
        ready: {
          type: 'ready',
          protocols: [1],
          capabilities: ['model', 'usage', 'proposal'],
          engine: profile.engine,
          version: runtimeVersion[profile.engine],
          maxRounds: 9,
          uid: 65532,
          cpu: 1,
          memory: 536870912,
          pids: 64,
          network: 'none',
        },
        close: async () => {
          closed++
          return recycled
        },
        pipe: {
          stopped: signal,
          receive: async (_a, _b, msg) => {
            steps++
            if (fail) throw Error('节点中断')
            assert.ok(msg)
            if (msg.type === 'turn') {
              n++
              return { type: 'generate', digest: digest(msg.payload) }
            }
            return msg.text.startsWith('{')
              ? { type: 'request', n, text: msg.text, action: JSON.parse(msg.text) }
              : { type: 'done', n, text: msg.text }
          },
        },
      }
    },
  }
  const key = digest(uid())
  const service = createWorkerService(dir, { name, key }, pool)
  service.http.listen(0, '127.0.0.1')
  await once(service.http, 'listening')
  t.after(() => service.drain(0))
  const endpoint = target(name, key, 'http://127.0.0.1:' + (service.http.address() as AddressInfo).port)
  return {
    dir,
    service,
    endpoint,
    fail: () => {
      fail = true
    },
    cleanup: (ok: boolean) => {
      recycled = ok
    },
    stats: () => ({ opened, closed, steps }),
  }
}
function request(): RunSpec {
  return {
    id: uid(),
    owner: uid(),
    epoch: 1,
    attempt: 1,
    job: uid(),
    run: uid(),
    steps: 2,
    engine: 'dsh',
    sandbox: 'docker',
    image,
  }
}
test('ARCH-05/06 · 启动、同序请求与关闭幂等，节点鉴权与排空，摘要补传并确认后清除', async (t) => {
  const { dir, service, endpoint: n, stats } = await node(t)
  const spec = request(),
    scope = mac(n, 'spec', JSON.stringify(spec)),
    path = '/runs/' + spec.id
  const start = () => workerCall(n, '/runs', scope, spec)
  const answers = await Promise.all([start(), start()])
  assert.deepEqual(answers[0], answers[1])
  assert.equal(stats().opened, 1)
  assert.equal((await fetch(n.url + '/ping')).status, 403)
  assert.equal(
    (await fetch(n.url + '/ping', { headers: signed(n, 'GET', '/ping', 'health', '', Date.now() - 1) }))
      .status,
    403,
  )
  assert.equal(
    (await fetch(n.url + path, { headers: signed(n, 'GET', path, digest('other'), '') })).status,
    403,
  )
  await assert.rejects(workerCall(n, '/runs', scope, { ...spec, job: uid() }))
  const turn: Command = {
    type: 'turn',
    n: 1,
    protocol: 1,
    payload: JSON.stringify({ system: input.system, text: input.text, history: [] }),
    plan: false,
  }
  const action = (seq: number, command: Command) => workerCall(n, path + '/actions', scope, { seq, command })
  const frames = await Promise.all([action(1, turn), action(1, turn)])
  assert.deepEqual(frames[0], frames[1])
  assert.equal(stats().steps, 1)
  await assert.rejects(action(1, { ...turn, plan: true }))
  await assert.rejects(action(3, { ...turn, n: 2 }))
  const result: Command = { type: 'result', text: '采购报价未发布', tokens: 11 }
  await action(2, result)
  const page = await workerCall(n, path + '/events?after=0', scope)
  assert.ok(Array.isArray(page.events))
  assert.deepEqual(
    page.events.map((e: { seq: number }) => e.seq),
    [1, 2],
  )
  assert.deepEqual((await workerCall(n, path + '/events?after=1', scope)).events, page.events.slice(1))
  assert.equal((await workerCall(n, path, scope)).head, 2)
  assert.equal((await workerCall(n, path + '/ack', scope, { seq: 1 })).ack, 1)
  assert.deepEqual((await workerCall(n, path + '/events?after=0', scope)).events, page.events.slice(1))
  await assert.rejects(workerCall(n, path + '/ack', scope, { seq: 3 }))
  for (const file of readdirSync(dir))
    assert.doesNotMatch(readFileSync(join(dir, file)).toString(), /内部采购计划|采购报价未发布|仅供内部阅读/)
  service.stopAccepting()
  assert.equal((await workerCall(n, '/ping', 'health')).draining, true)
  const other = request()
  await assert.rejects(workerCall(n, '/runs', mac(n, 'spec', JSON.stringify(other)), other))
  for (let i = 0; i < 2; i++) assert.equal((await workerCall(n, path + '/cancel', scope, {})).released, true)
  await assert.rejects(start())
  assert.deepEqual(stats(), { opened: 1, closed: 1, steps: 2 })
  assert.throws(() => new RemoteRunner([], 'docker', image, 1))
})
test('ARCH-09 · 启动未送达时先登记取消，迟到的启动不能再开工作区，已启动却缺少记录的仍需核对', async (t) => {
  const { endpoint: n, stats } = await node(t)
  const remote = new RemoteRunner([n], 'docker', image, 2)
  const spec = request(),
    scope = mac(n, 'spec', JSON.stringify(spec))
  const receipt = { node: n.name, id: spec.id, scope, cursor: 0, opened: false }
  const saved = (ref: typeof receipt) =>
    ({
      id: uid(),
      job: uid(),
      at: Date.now(),
      status: 'error',
      isolation: {
        state: 'cleanup-pending',
        provider: 'docker',
        receipt: digest(ref.id).slice(0, 24),
        remote: [ref],
      },
    }) as Run
  const missing = saved({ ...receipt, id: uid(), opened: true })
  const delayed = saved(receipt)
  await remote.restore({
    pendingCleanup: () => [missing, delayed],
    confirmCleanup(rows) {
      assert.deepEqual(rows, [missing, delayed])
    },
  })
  assert.equal(missing.isolation?.remote?.[0].closed, undefined)
  assert.equal(delayed.isolation?.remote?.[0].closed, true)
  assert.equal(remote.info().cleanup, 1)
  assert.equal((await workerCall(n, '/runs/' + spec.id, scope)).state, 'released')
  await assert.rejects(workerCall(n, '/runs', scope, spec))
  assert.equal(stats().opened, 0)
})

test('ARCH-09 · 原节点回收待核时保持待核，恢复后幂等关闭且不重开工作区', async (t) => {
  const host = await node(t)
  const spec = request()
  const scope = mac(host.endpoint, 'spec', JSON.stringify(spec))
  await workerCall(host.endpoint, '/runs', scope, spec)
  const cancel = () => workerCall(host.endpoint, '/runs/' + spec.id + '/cancel', scope, {})
  host.cleanup(false)
  assert.equal((await cancel()).released, false)
  assert.equal((await cancel()).released, false)
  host.cleanup(true)
  assert.equal((await cancel()).released, true)
  assert.equal((await cancel()).released, true)
  assert.deepEqual(host.stats(), { opened: 1, closed: 1, steps: 0 })
})

test('ARCH-07/09 · 第二次模型返回时节点中断，新节点重建离线进度，模型和已完成的操作均不重发', async (t) => {
  const a = await node(t),
    b = await node(t, 'beta')
  const remote = new RemoteRunner([a.endpoint, b.endpoint], 'docker', image, 2)
  await remote.health()
  const slots = remote.reserve(1)
  const run = { id: uid(), job: uid() } as Run
  let epoch = 1
  slots.ownership = {
    owner: uid(),
    attempt: 1,
    get epoch() {
      return epoch
    },
    verify() {
      assert.ok(epoch <= 2)
    },
    async transfer(id) {
      assert.equal(id, run.id)
      epoch++
    },
  }
  let calls = 0,
    operations = 0,
    writes = 0
  const lease = await remote.start(
    run,
    input.signal,
    async () => {
      calls++
      if (calls === 2) a.fail()
      return { text: calls === 1 ? '{"action":"call","name":"查询"}' : '办理成功', tokens: 5 }
    },
    slots,
    async () => {
      writes++
    },
  )
  try {
    assert.deepEqual(
      await lease.generate(input, {
        rounds: 2,
        next: async () => {
          operations++
          return '已有回执'
        },
      }),
      { text: '办理成功', tokens: 10 },
    )
    assert.equal(calls, 2)
    assert.equal(operations, 1)
    assert.equal(slots.ownership.epoch, 2)
    assert.ok(writes >= 7)
    const [old, next] = run.isolation!.remote!
    assert.equal(old.cursor, 3)
    assert.equal(next.cursor, 4)
    assert.equal((await workerCall(b.endpoint, '/runs/' + next.id, next.scope)).ack, 4)
  } finally {
    assert.equal(await lease.close(), true)
    slots.release()
  }
  assert.deepEqual(a.stats(), { opened: 1, closed: 1, steps: 4 })
  assert.deepEqual(b.stats(), { opened: 1, closed: 1, steps: 4 })
  assert.equal(remote.info().active, 0)
})

test('ARCH-05/08 · HTTPS 入口丢掉启动和两次动作响应，补传原事件并确认，全程只创建一个工作区', async (t) => {
  const host = await node(t)
  const tls = certificate(t),
    before = getCACertificates('default')
  let starts = 0,
    actions = 0,
    reads = 0,
    model = 0,
    failure: unknown
  const proxy = createServer(tls, async (req, res) => {
    try {
      const blocks: Buffer[] = []
      for await (const chunk of req) blocks.push(chunk)
      const headers = new Headers({ 'Content-Type': 'application/json' })
      for (const k of ['x-mira-until', 'x-mira-scope', 'x-mira-signature'])
        headers.set(k, String(req.headers[k]))
      const result = await fetch(host.endpoint.url + req.url, {
        method: req.method,
        body: blocks.length ? Buffer.concat(blocks) : undefined,
        headers,
      })
      const raw = await result.text()
      assert.equal(result.status, 200)
      if (req.url === '/runs' && ++starts === 1) {
        res.destroy()
        return
      }
      if (req.url?.endsWith('/actions')) {
        actions++
        res.destroy()
        return
      }
      if (req.url?.includes('/events?')) reads++
      res.writeHead(200, { 'Content-Type': 'application/json' }).end(raw)
    } catch (e) {
      failure = e
      res.destroy()
    }
  })
  t.after(async () => {
    try {
      await proxy[Symbol.asyncDispose]()
    } finally {
      setDefaultCACertificates(before)
    }
  })
  setDefaultCACertificates([tls.cert])
  proxy.listen(0, '127.0.0.1')
  await once(proxy, 'listening')
  const { name, key } = host.endpoint
  const endpoint = target(name, key, 'https://127.0.0.1:' + (proxy.address() as AddressInfo).port)
  const remote = new RemoteRunner([endpoint], 'docker', image, 1)
  const run = { id: uid(), job: uid(), at: Date.now(), status: 'running' } as Run
  const checkpoints: number[] = []
  const lease = await remote.start(
    run,
    input.signal,
    async () => {
      model++
      return { text: '原编号补传', tokens: 3 }
    },
    undefined,
    async () => {
      checkpoints.push(run.isolation?.remote?.[0].cursor ?? -1)
    },
  )
  try {
    assert.equal((await lease.generate(input)).text, '原编号补传')
  } finally {
    assert.equal(await lease.close(), true)
  }
  assert.ifError(failure)
  assert.deepEqual(checkpoints, [0, 1, 2])
  assert.deepEqual({ starts, actions, reads, model }, { starts: 2, actions: 2, reads: 2, model: 1 })
  assert.deepEqual(host.stats(), { opened: 1, closed: 1, steps: 2 })
  const ref = run.isolation!.remote![0]
  const state = await workerCall(endpoint, '/runs/' + ref.id, ref.scope)
  assert.deepEqual([state.ack, state.state], [2, 'released'])
})
