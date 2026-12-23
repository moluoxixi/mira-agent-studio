import test, { type TestContext } from 'node:test'
import assert from 'node:assert/strict'
import { setTimeout as delay } from 'node:timers/promises'
import { Store } from '../../../src/infrastructure/storage/store.ts'
import { Runtime } from '../../../src/modules/runtime/runtime.ts'
import { Jobs } from '../../../src/modules/jobs/jobs.ts'
import {
  businessApi,
  businessView,
  getOperation,
  recoverOperations,
} from '../../../src/modules/operations/operations.ts'
import { discover } from '../../../src/modules/mcp/mcp.ts'
import { digest } from '../../../src/domain/core.ts'
import { emptyConfig, type Action } from '@mira/domain/types'
import type { Role } from '@mira/contracts/identity'
import type { WorkItem, WorkSummary } from '@mira/domain/web'
import { progressLabel, nextStep } from '@mira/domain/business'
import { Program } from '../../../src/modules/operations/program.ts'
import { standardEnvironment, type Progress } from '@mira/domain/execution'
import type { Sandboxes, ExecutionLease } from '@mira/runner/sandbox'
import type { Generate } from '../../../src/modules/models/models.ts'
import { todayCalls } from '../../../src/modules/billing/usage.ts'
import { confirmTrialFixture } from '../../../../../tests/helpers/employee-trial.ts'
import type { CaseDetail } from '@mira/domain/staff'

const target = 'https://erp.example.test/mcp'
const receipt = 'PO-2003'
const args = { shop: '南', amount: 100, count: 2 }
function decision(request: WorkSummary) {
  const { approvalRequestId, updated: expectedRevision } = request
  assert.ok(approvalRequestId)
  return { approvalRequestId, expectedRevision, commandId: 'review-' + approvalRequestId }
}
async function fixture(t: TestContext, scenario: 'purchase' | 'workflow' | 'quote' = 'purchase') {
  const workflow = scenario === 'workflow'
  const env = process.env,
    fetch = globalThis.fetch
  t.after(() => {
    process.env = env
    globalThis.fetch = fetch
  })
  process.env = {
    MIRA_BROKER_ROUTES: JSON.stringify({ purchase: target }),
    MIRA_BROKER_URL: 'https://identity.example.test/exchange',
    MIRA_BROKER_KEY: 'local-fixture',
    MIRA_BROKER_ALLOW_LOCAL: '1',
  }
  const result = { type: 'done', lookup: 'done', pause: async () => {}, interrupt: '' }
  const invocations: Record<string, unknown>[] = []
  const calls: string[] = [],
    actors: string[] = [],
    inputs: string[] = [],
    lookups: string[] = []
  const created = new Set<string>()
  const inputSchema = {
    type: 'object',
    properties: { shop: { type: 'string' }, amount: { type: 'number' }, count: { type: 'integer' } },
    required: ['shop', 'amount', 'count'],
    additionalProperties: false,
  }
  globalThis.fetch = async (input, init) => {
    const req = new Request(input, init)
    if (req.method === 'GET') return new Response(null, { status: 405 })
    const { actor, id, method, params, binding, resource, invocation } = await req.json()
    if (req.url === 'https://identity.example.test/exchange') {
      actors.push(actor)
      if (invocation) invocations.push(invocation)
      return Response.json({
        audience: 'purchase',
        expires_in: 45,
        access_token: 'fixture-only',
        allowed: true,
        binding,
        resource,
        actor,
      })
    }
    assert.equal(req.url, target)
    assert.equal(req.headers.get('Authorization'), 'Bearer fixture-only')
    const rpc = (result: object) => Response.json({ jsonrpc: '2.0', id, result })
    if (method === 'initialize')
      return rpc({
        protocolVersion: params.protocolVersion,
        serverInfo: { name: 'purchase', version: '1.0.0' },
        capabilities: { tools: {} },
      })
    if (method === 'notifications/initialized') return new Response(null, { status: 202 })
    if (method === 'tools/list')
      return rpc({
        tools: [
          scenario === 'quote'
            ? { name: 'lookup_cost', annotations: { readOnlyHint: true }, inputSchema }
            : { name: 'create_purchase', inputSchema },
          {
            name: 'read_receipt',
            annotations: { readOnlyHint: true },
            inputSchema: {
              type: 'object',
              properties: { operationId: { type: 'string' } },
              required: ['operationId'],
            },
          },
          { name: 'payment', inputSchema },
          ...(workflow
            ? [
                { name: 'reserve_inventory', inputSchema },
                { name: 'request_delivery', inputSchema },
              ]
            : []),
        ],
      })
    assert.equal(method, 'tools/call')
    const respond = (structuredContent: object, isError = false) =>
      rpc({ isError, structuredContent, content: [{ type: 'text', text: '受限底价-9001' }] })
    if (params.name === 'read_receipt') {
      lookups.push(params.arguments.operationId)
      return respond({ receipt, operationId: params.arguments.operationId, status: result.lookup })
    }
    const operationId = params._meta['mira.local/operationId']
    assert.ok(operationId)
    calls.push(operationId)
    if (
      result.type === 'unavailable' ||
      (result.type === 'thirdUnavailable' && params.name === 'request_delivery')
    )
      return respond({ operationId, code: 'SERVICE_UNAVAILABLE', delivered: false }, true)
    if (result.type === 'invalid') return respond({ operationId, code: 'INVALID_ARGUMENT' }, true)
    if (result.type === 'deniedWithReceipt')
      return respond(
        { operationId, receipt, status: 'denied', code: 'BUSINESS_DENIED', secretCost: '内部价格' },
        true,
      )
    if (result.type === 'denied') return respond({ operationId, code: 'BUSINESS_DENIED' }, true)
    if (params.name === 'lookup_cost') {
      // The business service decides the outcome. Internal annotations are not approved result fields.
      const ceiling = 127.83
      return respond({
        operationId,
        shop: params.arguments.shop,
        status: 'done',
        conclusion: params.arguments.amount <= ceiling ? '符合核价标准' : '需复核',
        internalRule: '受限核价方法-7788，限额' + ceiling,
      })
    }
    created.add(operationId)
    await result.pause()
    if (result.type === 'lost') throw Error('模拟业务受理后断线 受限底价-9001')
    return respond({
      operationId,
      receipt,
      status: result.type === 'thirdUnavailable' ? 'done' : result.type,
      shop: '南',
      secretCost: '受限底价-9001',
    })
  }
  const store = new Store(':memory:', () => [
    { id: 'local', provider: 'local', name: '采购', context: 8192, ready: true },
  ])
  const owner = store.onboard().user,
    team = store.profile(owner).teams[0].id
  const act = (x: Action) => store.execute(owner, { team, ...x }) as string
  const register = (role: Role) => {
    const session = store.onboard()
    store.execute(session.user, { op: 'team.join', code: act({ op: 'invite', role }), team })
    return session
  }
  const account = register('member'),
    user = account.user,
    reviewer = register('member').user,
    publisher = register('publisher').user
  const source = act({ op: 'connector.save', kind: 'mcp', name: '采购系统', url: target, target: 'purchase' })
  const service = await discover(team, source, store.registry.get(team, source), store.identity(owner, team))
  store.execute(owner, { team, op: 'service.add' }, service)
  const [tool, receiptTool, payment, ...later] = service.capabilities.map((c) => c.id)
  act({
    op: 'service.update',
    id: service.id,
    at: service.at,
    enabled: true,
    allowed: [tool, receiptTool, payment, ...later],
  })
  const config = {
    ...emptyConfig('local'),
    name: '采购助手',
    prompt: '按业务回执说明结果',
    services: [{ id: service.id, caps: workflow ? [tool, ...later] : [tool, payment] }],
  }
  if (workflow) {
    config.execution = 'auto'
    const space = store.space(owner, team).team
    space.environments = [{ ...standardEnvironment, allowExternal: true, allowTools: true }]
    store.write(space)
  }
  const agent = act({ op: 'agent.save', config })
  act({ op: 'agent.publish', id: agent, rev: 1, note: '', audience: 'team' })
  const api = (x: Action, who = owner) =>
    businessApi(store, who, { team, ...x }, who === user ? digest(account.token) : undefined)
  const rule = {
    op: 'rule',
    service: service.id,
    tool,
    kind: 'write',
    enabled: true,
    until: Date.now() + 86400000,
    agents: [agent],
    people: [user],
    approvers: [reviewer, owner],
    fields: ['amount', 'shop', 'count'],
    results: ['receipt', 'status'],
    scopeField: 'shop',
    scopes: { [user]: ['南'] },
    amountField: 'amount',
    amountLimit: 500,
    dailyAmount: 750,
    quantityField: 'count',
    quantityLimit: 5,
    dayLimit: 3,
    receiptTool,
    reason: '模拟采购授权',
    rev: 0,
  }
  // Exercise the real worker, journal, billing and MCP transport. Only the
  // model, isolated worker process and external recipients are synthetic.
  const slots = { reserved: 0, active: 0 }
  const sandbox = {
    available: () => true,
    reserve(size: number) {
      slots.reserved += size
      return {
        size,
        busy: 0,
        release() {
          slots.reserved -= size
        },
      }
    },
    async start(_run: unknown, _signal: AbortSignal, gateway: Generate): Promise<ExecutionLease> {
      slots.active++
      return {
        async generate(g, plan) {
          const out = await gateway(g)
          if (out.text.startsWith('{')) await plan!.next(JSON.parse(out.text))
          return out
        },
        async close() {
          slots.active--
          return true
        },
      }
    },
  } as unknown as Sandboxes
  const runtime = new Runtime(
    store,
    async (g) => {
      if (result.interrupt === 'lease')
        store.db.prepare('UPDATE jobLeases SET until=0 WHERE team=?').run(team)
      if (result.interrupt === 'answer') throw Error('模型回答中断')
      inputs.push(scenario === 'quote' ? JSON.stringify([g.system, g.text, g.history]) : g.system)
      return {
        text:
          workflow && inputs.length <= 3
            ? JSON.stringify({ action: 'call', id: 'T' + inputs.length, args })
            : '核对完毕',
        tokens: 5,
      }
    },
    workflow ? sandbox : undefined,
  )
  const jobs = new Jobs(runtime)
  const active = [jobs]
  const restart = async () => {
    await active.at(-1)!.close()
    store.recoverInterruptedRuns()
    const next = new Jobs(runtime)
    active.push(next)
    return next
  }
  t.after(async () => {
    await Promise.all(active.map((j) => j.close()))
    store.db.close()
  })
  const view = (who = user) => businessView(store, who, team).receipts
  const send = (nonce = 'submit', fields = args, extra: Record<string, unknown> = {}) =>
    active.at(-1)!.start(
      user,
      {
        team,
        op: 'send',
        agent,
        v: 1,
        text: '按单采购',
        nonce,
        operation: { service: service.id, cap: tool, args: fields },
        confirmed: true,
        ...extra,
      },
      undefined,
      digest(account.token),
    )
  const read = (id: string) =>
    JSON.parse(String(store.db.prepare('SELECT body FROM jobs WHERE id=?').get(id)?.body)) as WorkItem
  const roots = (id: string) =>
    store.db
      .prepare(
        "SELECT json_extract(body,'$.attempt') AS attempt FROM jobEvents WHERE team=? AND job=? AND json_extract(body,'$.type')='run' ORDER BY seq",
      )
      .all(team, id)
      .map((r) => r.attempt)
  const approve = (id: string, who = read(id).assignedReviewer!) => {
    const j = active.at(-1)!
    const { proof, approvalRequestId, expectedRevision } = j.inspect(who, { op: 'inspect', id, team })
    j.update(who, {
      op: 'approve',
      team,
      id,
      proof,
      approvalRequestId,
      expectedRevision,
      commandId: 'manual-' + approvalRequestId,
    })
  }
  const finish = async (id: string) => {
    active.at(-1)!.pump()
    for (let i = 0; i < 300; i++) {
      const j = read(id)
      if (!['running', 'queued'].includes(j.status)) {
        await delay(1)
        return j
      }
      await delay(5)
    }
    throw Error('任务没有结束')
  }
  actors.length = 0
  invocations.length = 0
  return {
    invocations,
    team,
    store,
    account,
    owner,
    user,
    reviewer,
    publisher,
    rule,
    api,
    send,
    jobs,
    approve,
    read,
    roots,
    finish,
    view,
    result,
    calls,
    actors,
    created,
    inputs,
    lookups,
    act,
    payment,
    agent,
    restart,
    later,
    slots,
    config,
  }
}
test('采购单单笔、数量、数据范围、字段、生效时间及高风险授权独立校验，超范围到达业务系统为零', async (t) => {
  const f = await fixture(t)
  assert.throws(() => f.send(), /权限/)
  await assert.rejects(f.api({ ...f.rule, tool: f.payment }), /高影响/)
  await assert.rejects(f.api({ ...f.rule, tool: f.payment, kind: 'critical' }), /高影响/)
  await assert.rejects(f.api({ ...f.rule, until: Date.now() - 100 }))
  await f.api(f.rule)
  for (const data of [
    { amount: 501 },
    { amount: -10 },
    { amount: 0.001 },
    { count: 6 },
    { shop: '北' },
    { count: 0 },
    { other: 42 },
  ])
    assert.throws(() => f.send('bad', { ...args, ...data }))
  const team = f.store.space(f.owner, f.team).team
  team.business!.rules[0].until = Date.now() - 1
  f.store.write(team)
  assert.throws(() => f.send(), /过期/)
  assert.equal(f.calls.length, 0)
  assert.equal(f.actors.length, 0)
})
test('本人及仅有发布权者不能审批，休假转交、超时、参数确认、重复提交、独立换票和结果字段', async (t) => {
  const f = await fixture(t)
  await f.api(f.rule)
  const j = f.send()
  assert.deepEqual(f.send(), j)
  assert.throws(() => f.send('submit', { ...args, amount: 200 }))
  assert.equal(f.read(j.id).assignedReviewer, f.owner)
  for (const who of [f.user, f.publisher]) {
    assert.throws(() => f.approve(j.id, who))
    assert.equal(f.jobs.list(who, { op: 'list', team: f.team }).approvals.length, 0)
  }
  f.act({ op: 'review.absence', id: f.owner, delegate: f.reviewer, until: Date.now() + 500000 })
  f.jobs.pump()
  assert.equal(f.read(j.id).assignedReviewer, f.reviewer)
  assert.throws(() => f.approve(j.id, f.owner))
  f.act({ op: 'review.absence', id: f.owner })
  f.store.db.prepare("UPDATE jobs SET body=json_set(body,'$.deadline',1) WHERE id=?").run(j.id)
  f.jobs.pump()
  assert.equal(f.read(j.id).assignedReviewer, f.owner)
  assert.throws(() => f.approve(j.id, f.reviewer))
  assert.throws(() => f.jobs.update(f.owner, { team: f.team, op: 'approve', id: j.id, args }), /不可更改/)
  f.approve(j.id)
  assert.throws(() => f.approve(j.id, f.owner))
  const final = await f.finish(j.id)
  assert.equal(final.status, 'done', final.error)
  assert.deepEqual(f.actors, [f.user])
  assert.equal(f.created.size, 1)
  assert.equal(f.calls.length, 1)
  assert.equal(f.view()[0].state, 'done')
  assert.match(f.inputs[0], /PO-2003/)
  assert.doesNotMatch(
    JSON.stringify([f.inputs, final, f.view(), f.store.state(f.owner, f.team)]),
    /受限底价|fixture-only/,
  )
  assert.equal(f.view(f.publisher).length, 0)
  const follow = f.send('correction', args, { replaces: f.view()[0].id, confirmCorrection: true })
  assert.equal(f.read(follow.id).status, 'approval')
  f.approve(follow.id)
  await f.finish(follow.id)
  const [next, prior] = f.view()
  assert.equal(next.previous, prior.id)
  assert.equal(prior.next, next.id)
  assert.notEqual(prior.approval, next.approval)
})
test('断网后未确定的操作禁止重发，删除聊天、重启后仍按操作编号只读查单', async (t) => {
  const f = await fixture(t)
  await f.api(f.rule)
  f.result.type = 'lost'
  const j = f.send()
  f.approve(j.id)
  const final = await f.finish(j.id)
  assert.equal(final.status, 'error')
  assert.equal(f.view()[0].state, 'unknown')
  assert.throws(() =>
    f.jobs.update(
      f.user,
      {
        op: 'closeWithReceipt',
        team: f.team,
        id: j.id,
        operationId: f.view()[0].id,
        expectedRevision: final.updated,
      },
      digest(f.account.token),
    ),
  )
  assert.throws(() => f.jobs.update(f.user, { op: 'retry', id: j.id, team: f.team }))
  f.jobs.update(f.user, { op: 'delete', session: j.session, team: f.team })
  await f.restart()
  assert.throws(() => f.send(), /重复/)
  const id = f.view()[0].id
  await f.api({ op: 'lookup', id }, f.user)
  assert.deepEqual(f.lookups, [id])
  assert.equal(f.view()[0].state, 'done')
  assert.equal(f.created.size, 1)
  assert.equal(f.calls.length, 1)
  assert.doesNotMatch(JSON.stringify(getOperation(f.store, f.team, id)), /按单采购|底价|南|fixture-only/)
})
test('明确拒绝、参数错误、已受理分别表达，人工补录只结案一次，不支持查单时待人工处理', async (t) => {
  const f = await fixture(t)
  await f.api({ ...f.rule, receiptTool: undefined })
  for (const state of ['invalid', 'denied', 'accepted']) {
    f.result.type = state
    const j = f.send(state)
    f.approve(j.id)
    const final = await f.finish(j.id)
    assert.equal(final.status, 'error')
    assert.equal(f.view()[0].state, state)
    assert.equal(f.view()[0].canLookup, false)
    assert.throws(() =>
      f.jobs.update(f.user, { team: f.team, op: 'retry', id: j.id }, digest(f.account.token)),
    )
  }
  const id = f.view()[0].id
  const x = { op: 'check', id, state: 'done', receipt, evidence: '记录-100' }
  await assert.rejects(f.api(x, f.user))
  await assert.rejects(f.api(x, f.publisher))
  await f.api(x, f.reviewer)
  await f.api(x, f.reviewer)
  await assert.rejects(f.api({ ...x, state: 'denied' }, f.reviewer))
  const count = f.store.db
    .prepare("SELECT count(*) n FROM audit WHERE team=? AND json_extract(body,'$.action')='人工核对回执'")
    .get(f.team)
  assert.equal(count?.n, 1)
})
test('刷新已批参数、每日金额上限和紧急停用都在业务派发之前拦住', async (t) => {
  const f = await fixture(t)
  await f.api(f.rule)
  const j = f.send()
  f.approve(j.id)
  f.store.db.prepare("UPDATE jobs SET body=json_set(body,'$.operation.args.amount',99) WHERE id=?").run(j.id)
  assert.equal((await f.finish(j.id)).status, 'error')
  assert.equal(f.calls.length, 0)
  for (const amount of [500, 400]) {
    const z = f.send(String(amount), { ...args, amount })
    f.approve(z.id)
    const out = await f.finish(z.id)
    assert.equal(out.status, amount === 500 ? 'done' : 'error', out.error)
  }
  assert.equal(f.calls.length, 1)
  const q = f.send('pending')
  f.approve(q.id)
  const stop = { op: 'stop', kind: 'agent', key: f.agent, reason: '暂停核对', rev: 1 }
  await f.api(stop)
  assert.equal((await f.finish(q.id)).status, 'error')
  await f.api({ ...stop, op: 'resume', rev: 2 })
  f.jobs.pump()
  assert.equal(f.calls.length, 1)
})
test('产品 03 · 派发后紧急停用，旧请求转核对，恢复不重发，原操作号可查证', async (t) => {
  const f = await fixture(t)
  await f.api(f.rule)
  const stop = { op: 'stop', kind: 'agent', key: f.agent, reason: '紧急复核', rev: 1 }
  const task = f.send('emergency')
  f.approve(task.id)
  f.result.pause = async () => {
    assert.equal(f.view()[0].state, 'sending')
    await f.api(stop)
  }
  const halted = await f.finish(task.id)
  assert.equal(halted.status, 'error')
  assert.equal(f.inputs.length, 0)
  assert.equal(f.created.size, 1)
  const [record] = f.view()
  assert.equal(record.state, 'unknown')
  assert.throws(() => f.send('blocked'), /紧急停用/)
  await f.api({ ...stop, op: 'resume', rev: 2 })
  f.jobs.pump()
  assert.throws(() => f.jobs.update(f.user, { op: 'retry', id: task.id, team: f.team }))
  await f.api({ op: 'lookup', id: record.id }, f.user)
  assert.equal(f.view()[0].state, 'done')
  assert.deepEqual(f.lookups, [record.id])
  assert.deepEqual(f.calls, [record.id])
})

test('登录引用重启后仅由原提交人补授权，之前的批准不得成为新凭证', async (t) => {
  const f = await fixture(t)
  await f.api(f.rule)
  const j = f.send()
  f.approve(j.id)
  const jobs = await f.restart()
  const paused = await f.finish(j.id)
  assert.equal(paused.status, 'paused')
  assert.equal(paused.pauseReason, 'login')
  assert.equal(f.calls.length, 0)
  assert.throws(() => jobs.update(f.owner, { op: 'resume', id: j.id, team: f.team }))
  jobs.update(f.user, { op: 'resume', id: j.id, team: f.team }, digest(f.account.token))
  assert.equal(f.read(j.id).status, 'approval')
  f.approve(j.id)
  assert.equal((await f.finish(j.id)).status, 'done')
  assert.deepEqual(f.actors, [f.user])
})
test('仅明确未送达可重试，沿用同一个操作号，重启时未收到回执的记录转入核对', async (t) => {
  const f = await fixture(t)
  await f.api(f.rule)
  f.result.type = 'unavailable'
  const j = f.send()
  f.approve(j.id)
  const first = await f.finish(j.id)
  assert.equal(first.status, 'error')
  assert.equal(f.view()[0].state, 'unavailable')
  f.result.type = 'done'
  const jobs = await f.restart()
  jobs.update(f.user, { op: 'retry', id: j.id, team: f.team }, digest(f.account.token))
  f.approve(j.id)
  assert.equal((await f.finish(j.id)).status, 'done')
  assert.equal(f.created.size, 1)
  assert.equal(f.calls.length, 2)
  assert.equal(f.calls[0], f.calls[1])
  f.store.db
    .prepare("UPDATE operations SET body=json_set(body,'$.state','sending') WHERE id=?")
    .run(f.calls[0])
  recoverOperations(f.store)
  assert.equal(f.view()[0].state, 'unknown')
})
test('三个必经步骤中第三步未送达，恢复持久化进度时只重做末步', async (t) => {
  const f = await fixture(t)
  const calls = [0, 0, 0]
  let saved: Progress = { steps: [] }
  const run = async () => {
    const progress = structuredClone(saved)
    const program = new Program({
      route: 'root',
      origins: [],
      team: () => f.store.space(f.owner, f.team).team,
      check() {},
      onStep() {},
      journal: {
        progress,
        async save() {
          saved = structuredClone(progress)
        },
      },
    })
    for (const n of [0, 1, 2])
      await program.fixed({
        id: 'T' + n,
        kind: 'operation',
        label: '第' + n + '步',
        binding: String(n),
        async execute(s) {
          calls[n]++
          if (n === 2 && calls[n] === 1) {
            s.outcome = 'unavailable'
            throw Error('未送达')
          }
          s.outcome = 'done'
          return [{ name: '回执', text: String(n) }]
        },
      })
  }
  await assert.rejects(run(), /未送达/)
  assert.equal(progressLabel({ status: 'error', actions: saved.steps }), '部分成功')
  await run()
  assert.deepEqual(calls, [1, 1, 2])
})

test('产品 01 · 真实队列中采购、预留、发货逐步审批，重启后只续未送达的第三步', async (t) => {
  const f = await fixture(t, 'workflow')
  const tools = [f.rule.tool, ...f.later]
  for (const [rev, tool] of tools.entries())
    await f.api({
      ...f.rule,
      tool,
      rev,
      people: [f.user, f.owner],
      scopes: { [f.owner]: ['南'], ...f.rule.scopes },
    })
  f.result.type = 'thirdUnavailable'
  const { team, user } = f
  const login = digest(f.account.token)
  const task = f.jobs.start(
    user,
    { op: 'send', team, text: '按单采购、预留库存、申请发货', agent: f.agent, v: 1, nonce: 'three' },
    undefined,
    login,
  )
  const approve = (jobs: Jobs, stage: number) => {
    const [request] = jobs.list(f.owner, { op: 'list', team }).approvals
    assert.equal(f.read(task.id).assignedReviewer, f.owner)
    assert.equal(request.id, task.id)
    assert.equal(request.actions?.[0].tool, tools[stage])
    const action = { op: 'approve', team, id: task.id, proof: request.actions![0].proof }
    const command = { ...action, ...decision(request) }
    const receipt = jobs.update(f.owner, command)
    assert.deepEqual(jobs.update(f.owner, command), receipt)
    assert.throws(() => jobs.update(f.owner, action), /已处理/)
    return command
  }
  let shipping: ReturnType<typeof approve> | undefined
  for (let stage = 0; stage < 3; stage++) {
    const waiting = await f.finish(task.id)
    assert.equal(waiting.status, 'approval', waiting.error)
    assert.equal(waiting.attempt, stage + 1)
    assert.equal(f.jobs.runtime.busy(user), false)
    assert.deepEqual(f.slots, { reserved: 0, active: 0 })
    assert.equal(todayCalls(f.store, team), stage + 1)
    shipping = approve(f.jobs, stage)
  }
  const first = await f.finish(task.id)
  assert.equal(first.status, 'error', first.error)
  assert.equal(first.attempt, 4)
  const list = f.jobs.list(user, { op: 'list', team, session: task.session })
  for (const item of [list.jobs[0], list.items[0]]) {
    assert.equal(progressLabel(item), '部分成功')
    assert.match(nextStep(item), /request_delivery/)
    assert.match(item.error!, /未送达/)
    assert.deepEqual(
      item.actions?.map((s) => s.outcome),
      ['done', 'done', 'unavailable'],
    )
  }
  const ids = first.progress!.steps.map((s) => s.id)
  assert.deepEqual(f.calls, ids)
  const priorOrders = ids.slice(0, 2).map((id) => getOperation(f.store, team, id))
  const jobs = await f.restart()
  f.result.type = 'done'
  jobs.update(user, { op: 'retry', team, id: task.id }, login)
  assert.equal(f.read(task.id).status, 'approval')
  assert.equal(f.read(task.id).attempt, 5)
  assert.deepEqual(f.roots(task.id), [1, 2, 3, 4])
  assert.deepEqual(f.calls, ids)
  assert.ok(shipping)
  const pending = f.read(task.id)
  assert.equal(pending.progress!.steps[2].proof, shipping.proof)
  assert.equal(pending.progress!.steps[2].approvedAt, undefined)
  assert.equal(jobs.update(f.owner, shipping)?.attempt, 4)
  assert.throws(() => jobs.update(f.owner, { ...shipping, commandId: 'stale' }), {
    code: 'RECONFIRM_REQUIRED',
  })
  assert.throws(() => jobs.update(f.owner, { op: 'approve', team, id: task.id, proof: shipping.proof }), {
    code: 'RECONFIRM_REQUIRED',
  })
  assert.deepEqual(f.read(task.id), pending)
  const current = approve(jobs, 2)
  assert.notEqual(current.approvalRequestId, shipping.approvalRequestId)
  assert.equal(f.read(task.id).attempt, 5)
  assert.deepEqual(f.roots(task.id), [1, 2, 3, 4])
  const completed = await f.finish(task.id)
  assert.equal(completed.status, 'done', completed.error)
  assert.equal(completed.attempt, 5)
  assert.deepEqual(f.roots(task.id), [1, 2, 3, 4, 5])
  assert.equal(jobs.update(f.owner, current)?.attempt, 5)
  assert.deepEqual(
    ids.slice(0, 2).map((id) => getOperation(f.store, team, id)),
    priorOrders,
  )
  assert.deepEqual(
    completed.progress?.steps.map((s) => s.id),
    ids,
  )
  assert.deepEqual(f.calls, [...ids, ids[2]])
  assert.equal(f.created.size, 3)
  assert.equal(f.view().length, 3)
  assert.ok(f.view().every((r) => r.state === 'done' && r.approval))
  assert.equal(todayCalls(f.store, team), 4)
  assert.deepEqual(f.slots, { reserved: 0, active: 0 })
})

test('产品 02 · 无查单能力的请求丢失响应，删除正文后按原审批登记一次结论', async (t) => {
  const f = await fixture(t)
  await f.api({ ...f.rule, receiptTool: undefined })
  f.result.type = 'lost'
  const task = f.send('lost-manual', args, { files: [{ name: '虚构订单.txt', text: '只在附件中的材料' }] })
  f.approve(task.id)
  await f.finish(task.id)
  const [r] = f.view()
  assert.equal(r.state, 'unknown')
  assert.equal(r.canLookup, false)
  assert.ok(r.approval)
  assert.equal(r.owner, f.user)
  await assert.rejects(f.api({ op: 'lookup', id: r.id }, f.user))
  f.jobs.update(f.user, { op: 'delete', team: f.team, session: task.session })
  const jobs = await f.restart()
  assert.throws(() => jobs.read(f.user, f.team, task.id))
  assert.throws(() => f.send('lost-manual'), /重复/)
  assert.equal(f.view(f.publisher).length, 0)
  assert.equal(f.view(f.reviewer)[0]?.approval, r.approval)
  assert.doesNotMatch(JSON.stringify(getOperation(f.store, f.team, r.id)), /只在附件中的材料|按单采购/)
  const x = { op: 'check', id: r.id, state: 'done', receipt, evidence: '工单-6' }
  await assert.rejects(f.api({ ...x, evidence: '' }, f.reviewer))
  await assert.rejects(f.api(x, f.publisher))
  await f.api(x, f.reviewer)
  const record = f.view()[0]
  await f.api(x, f.reviewer)
  assert.deepEqual(f.view()[0], record)
  assert.equal(record.receipt, receipt)
  assert.equal(record.checkedBy, f.reviewer)
  assert.equal(record.state, 'done')
  assert.equal(record.evidence, '工单-6')
  assert.equal(f.calls.length, 1)
  assert.equal(f.created.size, 1)
})

test('产品 01 · 数字员工按原事项续办，未送达的末步重新审批，前两单与费用不重复', async (t) => {
  const f = await fixture(t, 'workflow')
  process.env.MIRA_BROKER_ALLOW_EMPLOYEES = '1'
  const { team, owner, agent, store } = f
  const tools = [f.rule.tool, ...f.later]
  const call = (x: Action) => f.jobs.staff.handle(owner, { team, ...x }) as { id: string }
  const { id: staff } = call({
    op: 'profile',
    stamp: store.state(owner, team).staffStamp,
    name: '小采',
    title: '采购跟单',
    department: '采购组',
    manager: owner,
    duties: '按单办事',
    agents: [agent],
    tools: tools.map((cap) => ({ service: f.rule.service, cap })),
  })
  confirmTrialFixture(f.jobs, owner, team, staff, agent)
  call({ op: 'status', staff, rev: 1, status: 'active' })
  for (const [rev, tool] of tools.entries())
    await f.api({
      ...f.rule,
      tool,
      rev,
      people: [staff, owner, f.reviewer],
      scopes: { [staff]: ['南'], [owner]: ['南'], [f.reviewer]: ['南'] },
    })
  f.result.type = 'thirdUnavailable'
  const { id } = call({
    op: 'create',
    staff,
    agent,
    lane: 'post',
    title: '跟单',
    text: '采购、预留并发货',
    nonce: 'delivery',
    deadline: Date.now() + 600000,
  })
  const detail = (jobs: Jobs) => jobs.staff.handle(owner, { op: 'detail', team, staff, id }) as CaseDetail
  const job = detail(f.jobs).job!
  const approve = (jobs: Jobs) => {
    const [request] = jobs.list(f.reviewer, { op: 'list', team }).approvals
    assert.equal(request.id, job)
    const command = { op: 'approve', team, id: job, proof: request.actions![0].proof, ...decision(request) }
    const receipt = jobs.update(f.reviewer, command)
    assert.deepEqual(jobs.update(f.reviewer, command), receipt)
    return command
  }
  let shipping: ReturnType<typeof approve> | undefined
  for (let stage = 0; stage < 3; stage++) {
    const waiting = await f.finish(job)
    assert.equal(waiting.status, 'approval', waiting.error)
    assert.equal(waiting.attempt, stage + 1)
    shipping = approve(f.jobs)
  }
  const first = await f.finish(job)
  assert.equal(first.status, 'error', first.error)
  assert.equal(first.attempt, 4)
  const entry = detail(f.jobs)
  assert.equal(entry.status, 'failed')
  assert.equal(entry.outputs.length, 1)
  assert.equal(entry.outputs[0].canRetry, true)
  assert.equal(progressLabel(entry.outputs[0]), '部分成功')
  assert.match(nextStep(entry.outputs[0]), /request_delivery/)
  const ids = first.progress!.steps.map((s) => s.id)
  assert.deepEqual(f.calls, ids)
  const priorOrders = ids.slice(0, 2).map((id) => getOperation(store, team, id))
  const jobs = await f.restart()
  f.result.type = 'done'
  assert.throws(() => jobs.update(f.reviewer, { op: 'retry', team, id: job }))
  jobs.update(owner, { op: 'retry', team, id: job })
  assert.equal(detail(jobs).status, 'working')
  assert.equal(f.read(job).attempt, 5)
  assert.deepEqual(f.roots(job), [1, 2, 3, 4])
  assert.ok(shipping)
  const pending = f.read(job)
  assert.equal(pending.status, 'approval')
  assert.equal(jobs.update(f.reviewer, shipping)?.attempt, 4)
  assert.throws(() => jobs.update(f.reviewer, { ...shipping, commandId: 'stale' }), {
    code: 'RECONFIRM_REQUIRED',
  })
  assert.throws(() => jobs.update(f.reviewer, { op: 'approve', team, id: job, proof: shipping.proof }), {
    code: 'RECONFIRM_REQUIRED',
  })
  assert.deepEqual(f.read(job), pending)
  assert.deepEqual(f.calls, ids)
  const current = approve(jobs)
  assert.notEqual(current.approvalRequestId, shipping.approvalRequestId)
  assert.equal(f.read(job).attempt, 5)
  assert.deepEqual(f.roots(job), [1, 2, 3, 4])
  const done = await f.finish(job)
  assert.equal(done.status, 'done', done.error)
  assert.equal(done.attempt, 5)
  assert.deepEqual(f.roots(job), [1, 2, 3, 4, 5])
  assert.equal(jobs.update(f.reviewer, current)?.attempt, 5)
  assert.deepEqual(
    ids.slice(0, 2).map((id) => getOperation(store, team, id)),
    priorOrders,
  )
  assert.deepEqual(
    done.progress!.steps.map((s) => s.id),
    ids,
  )
  assert.deepEqual(f.calls, [...ids, ids[2]])
  assert.equal(f.created.size, 3)
  assert.equal(detail(jobs).status, 'review')
  assert.equal(detail(jobs).outputs.length, 1)
  assert.equal(detail(jobs).job, job)
  assert.equal(todayCalls(store, team), 4)
})

test('SEC-14 · 小采使用专属核价方法，模型与交付物只收到业务判断，底价及机密规则留在业务端', async (t) => {
  const f = await fixture(t, 'quote')
  process.env.MIRA_BROKER_ALLOW_EMPLOYEES = '1'
  const { team, owner, agent, store, jobs, rule } = f
  const call = (x: Action) => jobs.staff.handle(owner, { team, ...x }) as { id: string }
  const profile = {
    op: 'profile',
    name: '小采',
    title: '核价员',
    department: '采购组',
    manager: owner,
    duties: '核价',
    agents: [agent],
    tools: [{ service: rule.service, cap: rule.tool }],
  }
  const { id: staff } = call({ ...profile, stamp: store.state(owner, team).staffStamp })
  const skill = f.act({
    op: 'skill.save',
    name: '核价',
    slug: 'check-quote',
    scope: 'restricted',
    agentIds: [agent],
    employeeIds: [staff],
    description: '只由采购岗位核对',
    content: '只转述核价接口的结论，不推算价格。',
  })
  f.act({ op: 'agent.save', id: agent, rev: 1, config: { ...f.config, skills: [{ id: skill, v: 1 }] } })
  f.act({ op: 'agent.publish', id: agent, rev: 2, audience: 'team', note: '' })
  call({ ...profile, id: staff, rev: 1, stamp: store.state(owner, team).staffStamp })
  confirmTrialFixture(jobs, owner, team, staff, agent)
  call({ op: 'status', staff, rev: 2, status: 'active' })
  await f.api({
    ...rule,
    kind: 'query',
    results: ['conclusion'],
    people: [staff, owner, f.reviewer],
    scopes: { [staff]: ['南'], [owner]: ['南'], [f.reviewer]: ['南'] },
  })
  const { id } = call({
    op: 'create',
    staff,
    agent,
    lane: 'post',
    title: '核价',
    text: '请核对南店报价',
    nonce: 'quote',
    deadline: Date.now() + 60000,
    operation: { service: rule.service, cap: rule.tool, args },
    confirmed: true,
  })
  const detail = () => jobs.staff.handle(owner, { op: 'detail', team, staff, id }) as CaseDetail
  const job = detail().job!
  const review = await f.finish(job)
  assert.equal(review.status, 'approval', review.error)
  assert.equal(f.calls.length, 0)
  f.approve(job, f.reviewer)
  const done = await f.finish(job)
  assert.equal(done.status, 'done', done.error)
  assert.equal(f.calls.length, 1)
  assert.deepEqual(f.actors, [staff])
  assert.equal(f.inputs.length, 1)
  assert.match(f.inputs[0], /只转述核价接口的结论/)
  assert.match(f.inputs[0], /符合核价标准/)
  assert.equal(detail().status, 'review')
  assert.doesNotMatch(
    JSON.stringify([f.inputs, done, detail(), f.view(owner)]),
    /受限核价方法|127\.83|受限底价|fixture-only/,
  )
})

test('产品 08 · 业务审批遵循团队时限，代理权限不足时保留原单并提示分配', async (t) => {
  const f = await fixture(t)
  f.act({ op: 'policy.update', reviewHours: 2 })
  await f.api({ ...f.rule, approvers: [f.owner] })
  const task = f.send('absence')
  const before = f.read(task.id)
  assert.ok(before.deadline! >= before.created + 7200000 && before.deadline! < before.created + 7205000)
  const proof = f.jobs.inspect(f.owner, { op: 'inspect', id: task.id, team: f.team }).proof
  f.act({ op: 'review.absence', id: f.owner, delegate: f.publisher, until: Date.now() + 600000 })
  f.jobs.pump()
  const held = f.read(task.id)
  assert.equal(held.status, 'approval')
  assert.equal(held.assignedReviewer, undefined)
  assert.match(held.error!, /业务权限分配/)
  for (const person of [f.owner, f.reviewer, f.publisher, f.user]) {
    assert.throws(() => f.jobs.update(person, { op: 'approve', id: task.id, team: f.team, proof }))
    assert.equal(f.jobs.list(person, { op: 'list', team: f.team }).approvals.length, 0)
  }
  assert.throws(() => f.send('new-without-reviewer'), /审批资格/)
  assert.equal(f.calls.length, 0)
  f.act({ op: 'review.absence', id: f.owner })
  f.jobs.pump()
  assert.equal(f.read(task.id).assignedReviewer, f.owner)
  assert.equal(f.jobs.inspect(f.owner, { op: 'inspect', id: task.id, team: f.team }).proof, proof)
  f.approve(task.id)
  assert.equal((await f.finish(task.id)).status, 'done')
  assert.equal(f.calls.length, 1)
})

test('产品 12 · 试点成员升级并生成业务回执，停止试点后保留未发布草稿、账单和原回执', async (t) => {
  const f = await fixture(t)
  const { act, team, agent, store, user } = f
  await f.api(f.rule)
  const save = (rev: number, prompt: string) =>
    act({ op: 'agent.save', id: agent, rev, config: { ...f.config, prompt } })
  save(1, '新版流程')
  act({ op: 'agent.publish', id: agent, rev: 2, audience: 'team', note: '试点', pilot: [user] })
  const version = (who: string) => store.state(who, team).team.agents.find((a) => a.id === agent)!.live
  assert.equal(version(user), 2)
  assert.equal(version(f.reviewer), 1)
  const task = f.send('pilot', args, { v: 2 })
  f.approve(task.id)
  assert.equal((await f.finish(task.id)).status, 'done')
  save(2, '尚未上线的新流程')
  const record = f.view()[0]
  const bill = () => store.db.prepare('SELECT body FROM billingCalls WHERE team=? ORDER BY rowid').all(team)
  const before = bill()
  assert.ok(before.length > 0)
  assert.equal(record.state, 'done')
  act({ op: 'agent.stopPilot', id: agent, v: 2, rev: 3 })
  const current = store.space(user, team).team.agents.find((a) => a.id === agent)!
  assert.equal(version(user), 1)
  assert.equal(version(f.reviewer), 1)
  assert.equal(current.rev, 3)
  assert.equal(current.draft.prompt, '尚未上线的新流程')
  assert.deepEqual(f.view()[0], record)
  assert.deepEqual(bill(), before)
  assert.equal(f.calls.length, 1)
})

test('产品 01、08 · 登录丢失后重新审批原自动操作，不能改由无业务权限的发布人放行', async (t) => {
  const f = await fixture(t, 'workflow')
  const { team, user, reviewer } = f
  await f.api({ ...f.rule, approvers: [reviewer] })
  const login = digest(f.account.token)
  const { id } = f.jobs.start(
    user,
    { op: 'send', team, agent: f.agent, v: 1, text: '按申请办理', nonce: 'new-login' },
    undefined,
    login,
  )
  const hold = await f.finish(id)
  assert.equal(hold.status, 'approval', hold.error)
  const step = hold.progress!.steps[0]
  const old = f.jobs.list(reviewer, { op: 'list', team }).approvals[0]
  f.jobs.update(reviewer, { team, op: 'approve', id, proof: step.proof })
  const jobs = await f.restart()
  assert.equal((await f.finish(id)).pauseReason, 'login')
  jobs.update(user, { op: 'resume', team, id }, login)
  const again = f.read(id)
  assert.equal(again.status, 'approval')
  assert.equal(again.assignedReviewer, reviewer)
  assert.equal(again.progress!.steps[0].status, 'review')
  assert.equal(again.progress!.steps[0].id, step.id)
  assert.equal(again.progress!.steps[0].approvedBy, undefined)
  assert.equal(again.progress!.steps[0].proof, step.proof)
  assert.throws(() => jobs.update(f.publisher, { op: 'approve', team, id, proof: step.proof }))
  const approve = { op: 'approve', team, id, proof: step.proof }
  assert.throws(() => jobs.update(reviewer, approve), { code: 'RECONFIRM_REQUIRED' })
  assert.throws(() => jobs.update(reviewer, { ...approve, ...decision(old) }), { code: 'RECONFIRM_REQUIRED' })
  assert.equal(f.calls.length, 0)
  const request = jobs.list(reviewer, { op: 'list', team }).approvals[0]
  assert.notEqual(request.approvalRequestId, old.approvalRequestId)
  const renewed = { ...approve, ...decision(request) }
  const receipt = jobs.update(reviewer, renewed)
  assert.deepEqual(jobs.update(reviewer, renewed), receipt)
  assert.equal(f.read(id).attempt, again.attempt)
  assert.equal(f.read(id).status, 'queued')
  assert.equal(f.calls.length, 0)
  await f.api({ ...f.rule, rev: 1, approvers: [f.owner] })
  assert.throws(() => jobs.update(reviewer, renewed), { status: 403 })
  assert.equal(f.calls.length, 0)
})

test('产品 01、02 · 中断恢复以持久化台账为准，拒绝、参数错误、已受理和未知均不得重放', async (t) => {
  const f = await fixture(t)
  await f.api(f.rule)
  const expected = {
    denied: '已明确拒绝',
    invalid: '参数错误',
    accepted: '已受理，待核对',
    lost: '结果未知，需核对回执',
  }
  const restore = new Map<string, string>()
  for (const [type, label] of Object.entries(expected)) {
    f.result.type = type
    const { id } = f.send(type)
    f.approve(id)
    const result = await f.finish(id)
    assert.equal(result.status, 'error', result.error)
    restore.set(id, label)
  }
  // Simulate a stop after registering delivery but before the final journal write.
  for (const [id] of restore) {
    f.store.db
      .prepare(
        "UPDATE jobs SET status='running',body=json_set(body,'$.status','running','$.progress.steps[0].status','running','$.progress.steps[0].outcome','sending') WHERE id=?",
      )
      .run(id)
  }
  const jobs = await f.restart()
  jobs.startWorker()
  for (const [id, label] of restore) {
    const item = jobs.list(f.user, { op: 'list', team: f.team }).jobs.find((j) => j.id === id)!
    assert.equal(progressLabel(item), label)
    assert.throws(() => jobs.update(f.user, { team: f.team, op: 'resume', id }, digest(f.account.token)))
  }
  assert.equal(f.calls.length, 4)
})

test('产品 01 · 审批间隙团队预算耗尽，恢复先复核剩余额度，购单未发出', async (t) => {
  const f = await fixture(t, 'workflow')
  await f.api(f.rule)
  const { user, team } = f
  const { id } = f.jobs.start(
    user,
    { op: 'send', team, agent: f.agent, v: 1, text: '采购申请', nonce: 'budget' },
    undefined,
    digest(f.account.token),
  )
  const hold = await f.finish(id)
  assert.equal(hold.status, 'approval', hold.error)
  assert.equal(todayCalls(f.store, team), 1)
  assert.deepEqual(f.slots, { active: 0, reserved: 0 })
  f.act({ op: 'team.update', name: '限额演练', budget: 1 })
  f.jobs.update(f.owner, { op: 'approve', team, id, proof: hold.progress!.steps[0].proof })
  const stopped = await f.finish(id)
  assert.match(stopped.error!, /上限|额度|预算/)
  assert.equal(f.calls.length, 0)
  assert.equal(f.created.size, 0)
  assert.equal(f.view().length, 0)
  assert.equal(todayCalls(f.store, team), 1)
  assert.deepEqual(f.slots, { active: 0, reserved: 0 })
})

test('先查后写的采购助手即使已审批也须命中本轮资料，未命中时不换票、不发请求', async (t) => {
  const f = await fixture(t)
  const id = f.act({ op: 'kb.create', name: '采购规范', scope: 'team' })
  f.act({ op: 'kb.save', id, name: '春季补货', content: '雪松毛巾的春季补货数量为 2 箱。' })
  const library = f.store.space(f.owner, f.team).team.services.find((s) => s.id === id)!
  f.act({
    op: 'agent.save',
    id: f.agent,
    rev: 1,
    config: { ...f.config, library: { id, caps: library.allowed }, requireLookup: true },
  })
  f.act({ op: 'agent.publish', id: f.agent, rev: 2, note: '先查后写', audience: 'team' })
  await f.api(f.rule)
  async function buy(nonce: string, text: string) {
    const { id } = f.send(nonce, args, { v: 2, text })
    assert.equal(f.read(id).status, 'approval')
    f.approve(id)
    return f.finish(id)
  }
  const missed = await buy('before', '冬季茶具订货')
  assert.equal(missed.status, 'error', missed.error)
  assert.match(missed.error || '', /本轮没有取得查询依据/)
  assert.equal(f.calls.length, 0)
  assert.equal(f.actors.length, 0)
  assert.equal(f.inputs.length, 0)
  assert.equal(f.view().length, 0)
  const found = await buy('after', '雪松毛巾的春季补货')
  assert.equal(found.status, 'done', found.error)
  assert.equal(f.calls.length, 1)
  assert.equal(f.actors.length, 1)
  assert.equal(f.view()[0].state, 'done')
  assert.match(f.inputs[0], /雪松毛巾/)
})

test('仅单次明确操作的发起人可看获准的回执字段，权限变化时刷新移除，审批摘要始终不含结果', async (t) => {
  const f = await fixture(t)
  await f.api(f.rule)
  const j = f.send()
  f.approve(j.id)
  const final = await f.finish(j.id)
  assert.equal(final.status, 'done', final.error)
  const page = (user: string, known = {}) =>
    f.jobs.list(user, { op: 'list', team: f.team, session: final.session, known })
  const before = page(f.user)
  const result = before.items[0].operationResult
  assert.ok(result)
  assert.equal(result.id, f.view()[0].id)
  assert.equal(result.kind, 'write')
  assert.deepEqual(result.fields, { receipt: f.view()[0].receipt, status: 'done' })
  assert.doesNotMatch(JSON.stringify(before.jobs), /operationResult|受限底价/)
  assert.doesNotMatch(JSON.stringify(page(f.owner)), /operationResult|受限底价/)
  const { itemRevision } = await import('@mira/domain/web')
  const known = { [final.id]: itemRevision(before.items[0]) }
  assert.equal(page(f.user, known).items.length, 0)
  await f.api({ ...f.rule, rev: 1, enabled: false })
  const current = page(f.user, known)
  assert.equal(current.items.length, 1)
  assert.equal(current.items[0].operationResult, undefined)
})

test('原系统明确拒绝并签发回执时只显示获准的结果与单号，拒绝详情不透传', async (t) => {
  const f = await fixture(t)
  await f.api(f.rule)
  f.result.type = 'deniedWithReceipt'
  const j = f.send()
  f.approve(j.id)
  const final = await f.finish(j.id)
  const page = f.jobs.list(f.user, { op: 'list', team: f.team, session: final.session })
  assert.equal(final.status, 'error')
  const result = page.items[0].operationResult
  assert.deepEqual(result?.fields, { status: 'denied', receipt: f.view()[0].receipt })
  assert.doesNotMatch(JSON.stringify(result), /secretCost|内部价格/)
})

test('仅指定业务系统获批后换票可带审核人和精确参数摘要，不发送审批凭据或原始参数', async (t) => {
  const f = await fixture(t)
  await f.api(f.rule)
  process.env.MIRA_BROKER_APPROVAL_TARGETS = 'other, purchase'
  const j = f.send()
  assert.equal(f.invocations.length, 0)
  f.approve(j.id)
  assert.equal((await f.finish(j.id)).status, 'done')
  assert.equal(f.invocations.length, 1)
  assert.deepEqual(f.invocations[0].approval, {
    reviewer: f.owner,
    inputsSha256: digest(
      JSON.stringify([
        ['amount', 100],
        ['count', 2],
        ['shop', '南'],
      ]),
    ),
  })
  assert.doesNotMatch(JSON.stringify(f.invocations), /南|shop|amount|proof|approvalSeal/)
  process.env.MIRA_BROKER_APPROVAL_TARGETS = 'other'
  const next = f.send('next')
  f.approve(next.id)
  assert.equal((await f.finish(next.id)).status, 'done')
  assert.equal(f.invocations[1].approval, undefined)
})

for (const interrupt of ['lease', 'answer']) {
  test('正式出库已经确认，回答中断后可核对原回执办结，不重新执行操作或生成回答 · ' + interrupt, async (t) => {
    const f = await fixture(t)
    await f.api(f.rule)
    f.result.interrupt = interrupt
    const j = f.send()
    f.approve(j.id)
    const stopped = await f.finish(j.id)
    assert.equal(stopped.status, interrupt === 'lease' ? 'paused' : 'error')
    assert.equal(f.view()[0].state, 'done')
    const jobs = await f.restart()
    const page = () => jobs.list(f.user, { team: f.team, session: stopped.session, op: 'list' }).items[0]
    const result = page().operationResult
    assert.equal(result?.fields.receipt, f.view()[0].receipt)
    assert.equal(result?.canClose, true)
    const request = {
      op: 'closeWithReceipt',
      team: f.team,
      id: j.id,
      operationId: result!.id,
      expectedRevision: page().updated,
    }
    const finish = (change = {}, user = f.user) =>
      jobs.update(user, { ...request, ...change }, digest(f.account.token))
    assert.throws(() => finish({ operationId: 'other' }))
    assert.throws(() => finish({ expectedRevision: 0 }))
    assert.throws(() => finish({}, f.owner))
    assert.throws(() => finish({ op: 'resume' }))
    const modelCalls = f.inputs.length
    finish()
    finish()
    const end = page()
    assert.equal(end.status, 'done')
    assert.match(end.answer, /回执/)
    assert.doesNotMatch(end.answer, /PO-2003|底价/)
    assert.equal(end.receiptClosedAtRevision, request.expectedRevision)
    assert.equal(end.error, undefined)
    assert.equal(end.operationResult?.canClose, undefined)
    assert.deepEqual(end.operationResult?.fields, result?.fields)
    assert.equal(end.attempt, stopped.attempt)
    assert.equal(end.runId, stopped.runId)
    assert.equal(end.history.filter((e) => e.text.includes('按业务回执办结')).length, 1)
    assert.equal(f.inputs.length, modelCalls)
    assert.equal(f.calls.length, 1)
    assert.equal(f.view().length, 1)
    await f.api({ ...f.rule, rev: 1, enabled: false })
    assert.equal(page().operationResult, undefined)
    assert.throws(() => finish())
  })
}
test('回复中断后如授权已撤销，不得按回执办结', async (t) => {
  const f = await fixture(t)
  await f.api(f.rule)
  f.result.interrupt = 'lease'
  const j = f.send()
  f.approve(j.id)
  const paused = await f.finish(j.id)
  const proof = f.view()[0]
  const request = {
    op: 'closeWithReceipt',
    team: f.team,
    id: j.id,
    operationId: proof.id,
    expectedRevision: paused.updated,
  }
  await f.api({ ...f.rule, rev: 1, enabled: false })
  assert.throws(() => f.jobs.update(f.user, request, digest(f.account.token)))
  assert.equal(f.read(j.id).status, 'paused')
  assert.equal(f.calls.length, 1)
})

test('确认后只保存了业务流水时，仅按现权回显单号，不从申请参数推算库存', async (t) => {
  const f = await fixture(t)
  await f.api(f.rule)
  f.result.interrupt = 'lease'
  const j = f.send()
  f.approve(j.id)
  const stopped = await f.finish(j.id)
  const store = (body: WorkItem) =>
    f.store.db.prepare('UPDATE jobs SET body=? WHERE id=?').run(JSON.stringify(body), j.id)
  const page = () => f.jobs.list(f.user, { op: 'list', team: f.team, session: j.session }).items[0]
  delete stopped.progress!.steps[0].result
  store(stopped)
  const result = page().operationResult
  assert.deepEqual(result?.fields, { status: 'done', receipt: f.view()[0].receipt })
  assert.equal(result?.canClose, true)
  const request = {
    op: 'closeWithReceipt',
    team: f.team,
    id: j.id,
    operationId: result!.id,
    expectedRevision: stopped.updated,
  }
  const finish = () => f.jobs.update(f.user, request, digest(f.account.token))
  const withPending = structuredClone(stopped)
  withPending.progress!.steps.push({
    ...withPending.progress!.steps[0],
    kind: 'agent',
    status: 'input',
    outcome: undefined,
    id: 'next',
  })
  store(withPending)
  assert.equal(page().operationResult?.canClose, undefined)
  assert.throws(finish)
  store(stopped)
  finish()
  assert.deepEqual(page().operationResult?.fields, result?.fields)
  assert.equal(f.calls.length, 1)
})
