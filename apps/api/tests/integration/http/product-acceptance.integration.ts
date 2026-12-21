import test, { type TestContext } from 'node:test'
import assert from 'node:assert/strict'
import { setTimeout as delay } from 'node:timers/promises'
import { Store } from '../../../src/infrastructure/storage/store.ts'
import { Jobs } from '../../../src/modules/jobs/jobs.ts'
import { Runtime } from '../../../src/modules/runtime/runtime.ts'
import { rpc } from '../../../src/protocols/a2a.ts'
import { egressApi } from '../../../src/modules/connections/egress.ts'
import { allowDestination } from '../../../../../tests/fixtures/allow-destination.ts'
import { emptyConfig, type Action } from '@mira/domain/types'
import { progressLabel, nextStep } from '@mira/domain/business'
import type { WorkItem } from '@mira/domain/web'
import { todayCalls } from '../../../src/modules/billing/usage.ts'
import type { Sandboxes, ExecutionLease } from '@mira/runner/sandbox'
import type { Generate } from '../../../src/modules/models/models.ts'

function fixture(t: TestContext, model: Generate, sandbox?: Sandboxes) {
  const store = new Store(':memory:', () => [
    { id: 'local', name: '虚构模型', provider: 'local', ready: true, context: 8192 },
  ])
  const user = store.onboard().user
  const team = store.profile(user).teams[1].id
  const act = (x: Action) => String(store.execute(user, { team, ...x }))
  const publish = (name: string, extra: object = {}) => {
    const id = act({ op: 'agent.save', config: { ...emptyConfig('local'), prompt: name, name, ...extra } })
    act({ op: 'agent.publish', id, rev: 1, note: '模拟发布', audience: 'team' })
    return id
  }
  const launch = () => new Jobs(new Runtime(store, model, sandbox))
  let jobs = launch()
  const restart = async () => {
    await jobs.close()
    store.recoverInterruptedRuns()
    jobs = launch()
    jobs.startWorker()
    return jobs
  }
  t.after(async () => {
    await jobs.close()
    store.db.close()
  })
  const wait = async (id: string, ok: (j: WorkItem) => boolean) => {
    jobs.pump()
    for (let i = 0; i < 500; i++) {
      const j = jobs.read(user, team, id)
      if (ok(j)) {
        await delay(1)
        return j
      }
      await delay(10)
    }
    const last = jobs.read(user, team, id)
    assert.fail('任务未达到预期状态 · ' + last.status + ' · ' + last.error)
  }
  return { user, team, store, act, publish, jobs, restart, wait }
}

test('产品 01 / 问题 07 · 远端查询连续 503 后重启续查，取消丢回执后收到原编号确认', async (t) => {
  const original = globalThis.fetch
  t.after(() => {
    globalThis.fetch = original
  })
  const url = 'https://peer.example.test/a2a'
  const calls: string[] = []
  let status = 'WORKING',
    errors = 3,
    cardOffline = false
  globalThis.fetch = async (input, init) => {
    const req = new Request(input, init)
    if (req.method === 'GET') {
      assert.equal(req.url, url + '/.well-known/agent-card.json')
      if (cardOffline) return new Response(null, { status: 503 })
      return Response.json({
        name: '远端复核',
        version: '1.0.0',
        defaultInputModes: ['text/plain'],
        defaultOutputModes: ['text/plain'],
        supportedInterfaces: [{ url, protocolBinding: 'JSONRPC', protocolVersion: '1.0' }],
      })
    }
    assert.equal(req.url, url)
    const { id, method, params } = await req.json()
    const reply = (result: object) => Response.json({ jsonrpc: '2.0', id, result })
    calls.push(method)
    const task = {
      id: 'external-901',
      contextId: 'orders',
      status: { state: 'TASK_STATE_' + status },
      artifacts: status === 'COMPLETED' ? [{ artifactId: 'record', parts: [{ text: '远端结论' }] }] : [],
    }
    if (method === 'SendMessage') return reply({ task })
    assert.equal(params.id, 'external-901')
    if (method === 'CancelTask' || errors-- > 0) return new Response(null, { status: 503 })
    return reply(task)
  }
  const f = fixture(t, async (g) => ({
    text: g.system.includes('远端结论') ? '已核实' : '未核实',
    tokens: 4,
  }))
  const { team, user, store } = f
  const peer = f.act({ op: 'connector.save', kind: 'a2a', url, name: '复核服务' })
  const agent = f.publish('订单复核', {
    links: [{ id: peer, v: store.registry.get(team, peer)!.at, brief: '复核订单记录' }],
  })
  await allowDestination((x) => egressApi(store, user, { team, ...x }), peer, 'peer', [agent])
  const { id } = f.jobs.start(user, { team, op: 'send', agent, v: 1, text: '核对虚构订单' })
  const paused = await f.wait(id, (j) => ['paused', 'error'].includes(j.status))
  assert.equal(paused.status, 'paused', paused.error)
  assert.equal(paused.progress!.steps[0].remoteId, 'external-901')
  assert.equal(f.jobs.runtime.busy(user), false)
  assert.equal(todayCalls(store, team), 0)
  assert.deepEqual(calls, ['SendMessage', 'GetTask', 'GetTask', 'GetTask'])
  status = 'COMPLETED'
  const second = await f.restart()
  cardOffline = true
  second.update(user, { team, id, op: 'resume' })
  const interrupted = await f.wait(id, (j) => ['paused', 'error'].includes(j.status))
  assert.equal(interrupted.status, 'paused', interrupted.error)
  assert.equal(interrupted.progress!.steps[0].remoteId, 'external-901')
  assert.deepEqual(calls, ['SendMessage', 'GetTask', 'GetTask', 'GetTask'])
  cardOffline = false
  second.update(user, { team, id, op: 'resume' })
  const done = await f.wait(id, (j) => ['done', 'error'].includes(j.status))
  assert.equal(done.status, 'done', done.error)
  assert.equal(done.answer, '已核实')
  assert.deepEqual(calls, ['SendMessage', 'GetTask', 'GetTask', 'GetTask', 'GetTask'])
  status = 'INPUT_REQUIRED'
  const later = second.start(
    user,
    { team, op: 'send', agent, v: 1, text: '核对另一张订单' },
    'external-message',
  )
  const waiting = await f.wait(later.id, (j) => j.status === 'paused')
  const task = waiting.progress!.steps[0].id
  second.update(user, { team, id: later.id, op: 'cancel' })
  await f.wait(later.id, (j) => calls.includes('CancelTask') && j.progress?.steps[0].status === 'pending')
  const third = await f.restart()
  const snapshot = async () => {
    const context = store.space(user, team)
    const result = await rpc(
      third,
      context.team,
      context.me,
      agent,
      { jsonrpc: '2.0', method: 'GetTask', id: 3, params: { id: later.id } },
      new AbortController().signal,
    )
    return (result as { result: { status: { state: string } } }).result.status.state
  }
  assert.equal(await snapshot(), 'TASK_STATE_WORKING')
  const pending = third.list(user, { op: 'list', team, session: later.session }).items[0]
  assert.equal(progressLabel(pending), '取消待确认')
  assert.match(nextStep(pending), /核对远端/)
  assert.doesNotMatch(pending.error!, /已取消/)
  assert.throws(() => third.update(user, { team, id: later.id, op: 'retry' }), /人工核对/)
  status = 'CANCELED'
  third.update(user, { team, id: later.id, op: 'verifyCancel', task })
  const cancelled = await f.wait(later.id, (j) => j.progress?.steps[0].status === 'cancelled')
  assert.equal(cancelled.error, '已取消')
  assert.equal(await snapshot(), 'TASK_STATE_CANCELED')
  assert.equal(calls.filter((name) => name === 'SendMessage').length, 2)
  assert.equal(calls.filter((name) => name === 'CancelTask').length, 1)
})

function simulatedSandbox() {
  let active = 0,
    slots = 0
  const sandbox = {
    available: () => true,
    reserve(size: number) {
      slots += size
      return {
        size,
        busy: 0,
        release() {
          slots -= size
        },
      }
    },
    async start(_run: unknown, _signal: AbortSignal, gateway: Generate): Promise<ExecutionLease> {
      active++
      return {
        generate: gateway,
        async close() {
          active--
          return true
        },
      }
    },
  } as unknown as Sandboxes
  return {
    sandbox,
    get active() {
      return active
    },
    get slots() {
      return slots
    },
  }
}

test('产品 01 / 问题 12 · 每日两次额度，子任务复核释放工作区，批准后主任务仅请求一次', async (t) => {
  let calls = 0
  const resources = simulatedSandbox()
  const { sandbox } = resources
  const f = fixture(
    t,
    async () => ({ text: ++calls === 1 ? '复'.repeat(2450) + '暂缓采购' : '复核已确认', tokens: 10 }),
    sandbox,
  )
  const { team, user, store } = f
  const reviewer = store.onboard().user
  store.execute(reviewer, { op: 'team.join', team, code: f.act({ op: 'invite', role: 'publisher' }) })
  f.act({ op: 'team.update', name: '虚构复核组', budget: 2 })
  const peer = f.publish('复核员')
  const agent = f.publish('采购员', {
    execution: 'flow',
    links: [{ id: peer, v: 1, brief: '复核材料', review: true }],
  })
  const { id } = f.jobs.start(user, { op: 'send', team, agent, v: 1, text: '核对采购记录' })
  const pending = await f.wait(id, (j) => ['approval', 'error'].includes(j.status))
  assert.equal(pending.status, 'approval', pending.error)
  assert.equal(todayCalls(store, team), 1)
  assert.equal(resources.active, 0)
  assert.equal(resources.slots, 0)
  assert.equal(f.jobs.runtime.busy(user), false)
  const jobs = await f.restart()
  const review = jobs.list(reviewer, { op: 'list', team }).approvals[0].actions![0]
  assert.match(String(review.arguments!['协作意见']), /暂缓采购$/)
  jobs.update(reviewer, { team, op: 'approve', id, proof: review.proof })
  assert.equal(todayCalls(store, team), 1)
  const done = await f.wait(id, (j) => ['done', 'error'].includes(j.status))
  assert.equal(done.status, 'done', done.error)
  assert.equal(todayCalls(store, team), 2)
  const blocked = jobs.start(user, { op: 'send', team, agent: peer, v: 1, text: '再次调用' })
  const result = await f.wait(blocked.id, (j) => ['done', 'error'].includes(j.status))
  assert.equal(result.status, 'error')
  assert.match(result.error!, /额度|预算|上限/)
  assert.equal(calls, 2)
  assert.equal(todayCalls(store, team), 2)
  assert.equal(resources.active, 0)
  assert.equal(resources.slots, 0)
})

test('问题 06 · 交办恰好 5000 字完整送达，复核人读到尾句并驳回，批准后改尾句不能继续', async (t) => {
  const brief = '逐项复核'
  const prefix = '分工要求：' + brief + '\n当前问题：'
  const text = '核'.repeat(5000 - prefix.length - 4) + '限额五百'
  const opinion = '复'.repeat(2450) + '暂缓采购'
  const received: string[] = []
  const { store, team, act, publish, user, jobs, wait } = fixture(
    t,
    async (g) => {
      received.push(g.text)
      return { text: opinion, tokens: 10 }
    },
    simulatedSandbox().sandbox,
  )
  const reviewer = store.onboard().user
  store.execute(reviewer, { op: 'team.join', team, code: act({ op: 'invite', role: 'publisher' }) })
  const peer = publish('复核员')
  const agent = publish('采购员', { execution: 'flow', links: [{ id: peer, v: 1, brief, review: true }] })
  const submit = async (nonce: string) => {
    const { id } = jobs.start(user, { op: 'send', team, agent, v: 1, text, nonce })
    const pending = await wait(id, (j) => ['approval', 'error'].includes(j.status))
    assert.equal(pending.status, 'approval', pending.error)
    assert.equal(received.at(-1), prefix + text)
    const [review] = jobs.list(reviewer, { op: 'list', team }).approvals
    assert.equal(review.id, id)
    const [step] = review.actions!
    assert.equal(step.arguments!['协作意见'], opinion)
    assert.ok(step.proof)
    return { id, team, proof: step.proof }
  }
  const first = await submit('declined')
  jobs.update(reviewer, { ...first, op: 'reject', reason: '复核意见要求暂缓采购' })
  assert.equal(jobs.read(user, team, first.id).status, 'rejected')
  const second = await submit('changed')
  jobs.update(reviewer, { ...second, op: 'approve' })
  // Preserve the approved proof and all preceding text while changing only the collaborator's final words.
  const changed = opinion.replace(/暂缓采购$/, '立即采购')
  const row = store.db
    .prepare(
      "UPDATE jobs SET body=json_set(body,'$.progress.steps[0].result[0].text',?) WHERE id=? AND json_extract(body,'$.progress.steps[0].result[0].text')=?",
    )
    .run(changed, second.id, opinion)
  assert.equal(row.changes, 1)
  const stopped = await wait(second.id, (j) => ['done', 'error'].includes(j.status))
  assert.equal(stopped.status, 'error')
  assert.match(stopped.error!, /已变更|已变化|失效/)
  assert.deepEqual(received, [prefix + text, prefix + text])
})

test('工作区回收抛错不会重复关闭、交付未核对的回答或占住账号并发名额', async (t) => {
  const resources = simulatedSandbox()
  let closes = 0
  const sandbox = {
    ...resources.sandbox,
    async start(_run: unknown, _signal: AbortSignal, gateway: Generate) {
      return {
        generate: gateway,
        async close() {
          closes++
          throw Error('cleanup failed')
        },
      }
    },
  } as unknown as Sandboxes
  const { jobs, user, team, publish } = fixture(t, async () => ({ text: '测试记录', tokens: 4 }), sandbox)
  const id = publish('回收检查')
  const events: Record<string, unknown>[] = []
  await jobs.runtime.run(
    user,
    { team, id, mode: 'live', rev: 1, text: '核对' },
    new AbortController().signal,
    (e) => events.push(e),
  )
  assert.equal(closes, 1)
  assert.equal(resources.slots, 0)
  assert.equal(jobs.runtime.busy(user), false)
  assert.equal(events.at(-1)?.type, 'error')
  assert.match(String(events.at(-1)?.message), /回收未确认/)
  assert.equal(
    events.some((e) => e.type === 'done'),
    false,
  )
})
