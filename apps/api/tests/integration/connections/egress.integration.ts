import test, { type TestContext } from 'node:test'
import assert from 'node:assert/strict'
import { Store } from '../../../src/infrastructure/storage/store.ts'
import { Jobs } from '../../../src/modules/jobs/jobs.ts'
import { Runtime } from '../../../src/modules/runtime/runtime.ts'
import { egressApi, permitDestination } from '../../../src/modules/connections/egress.ts'
import { businessApi } from '../../../src/modules/operations/operations.ts'
import { emptyConfig, type Action } from '@mira/domain/types'
import { authorization, type Identity } from '../../../src/modules/connections/registry.ts'
import { fingerprint } from '../../../src/domain/core.ts'
import { discover } from '../../../src/modules/mcp/mcp.ts'
import { searchLibrary } from '../../../src/modules/knowledge/knowledge.ts'
import { generate } from '../../../src/modules/models/models.ts'
import { emitEvent, logsApi } from '../../../src/modules/logs/logs.ts'
import { incidentApi } from '../../../src/modules/governance/incident.ts'
import type { LogPage } from '@mira/domain/logs'
import { confirmEmployeeTrial } from '../../../../../tests/helpers/employee-trial.ts'

function fixture(t: TestContext) {
  const initial = globalThis.fetch
  const store = new Store(':memory:', () => [
    { id: 'local', name: '本机', provider: 'local', ready: true, context: 8192 },
  ])
  t.after(() => {
    globalThis.fetch = initial
    store.db.close()
  })
  const { user } = store.onboard(),
    team = store.profile(user).teams[0].id
  const act = (x: Action) => store.execute(user, { ...x, team }) as string
  const grant = (target: string, fields: string[], args: Record<string, unknown> = {}) =>
    egressApi(store, user, {
      team,
      op: 'save',
      target,
      fields,
      all: true,
      confirm: true,
      until: Date.now() + 600000,
      rev: store.space(user, team).team.egress?.revision || 0,
      ...args,
    })
  const peer = act({ op: 'connector.save', kind: 'a2a', name: '协作方', url: 'https://peer.example.test/a' })
  const model = act({
    op: 'connector.save',
    kind: 'chat',
    name: '外部模型',
    url: 'https://model.example.test/v1',
    model: 'test',
  })
  act({ op: 'model.update', models: ['local', model], defaultModel: 'local' })
  const agent = (remote: boolean) => {
    const config = {
      ...emptyConfig(remote ? model : 'local'),
      name: remote ? '原文处理' : '交办订单',
      prompt: '按授权内容整理',
      links: remote ? [] : [{ id: peer, v: store.registry.get(team, peer)!.at, brief: '只核对订单状态' }],
    }
    const id = act({ op: 'agent.save', config })
    act({ op: 'agent.publish', id, rev: 1, note: '', audience: 'team' })
    return id
  }
  const calls: string[] = [],
    queries: string[] = []
  globalThis.fetch = async (input, init) => {
    const req = new Request(input, init)
    calls.push(req.url)
    if (req.method === 'GET')
      return Response.json({
        name: '接收端',
        version: '1.0.0',
        supportedInterfaces: [
          { url: 'https://peer.example.test/a', protocolBinding: 'JSONRPC', protocolVersion: '1.0' },
        ],
        defaultInputModes: ['text/plain'],
        defaultOutputModes: ['text/plain'],
      })
    const body = await req.json()
    queries.push(JSON.stringify(body))
    return Response.json({
      id: body.id,
      jsonrpc: '2.0',
      result: {
        message: {
          messageId: 'result',
          role: 'ROLE_AGENT',
          parts: [{ text: JSON.stringify({ status: '已出库', salePrice: '内部购入价441' }) }],
        },
      },
    })
  }
  const delivered: string[] = []
  const runtime = new Runtime(store, async (g) => {
    delivered.push(JSON.stringify([g.text, g.system, g.history]))
    return { text: '已完成', tokens: 1 }
  })
  // A short numeric marker can occur in a random event id or timestamp.
  async function run(id: string, question: string, files = false) {
    const events: Record<string, unknown>[] = []
    await runtime.run(
      user,
      { team, id, mode: 'live', rev: 1, text: question },
      t.signal,
      (e) => events.push(e),
      undefined,
      { files: files ? [{ name: '附件.txt', text: '不允许发送的整表柠檬青杉' }] : [] },
    )
    return events.at(-1)!
  }
  const audit = (as = user) =>
    (logsApi(store, as, { op: 'list', team, filter: { source: 'egress' } }) as LogPage).items.reverse()
  const incident = (x: Action) => incidentApi(store, user, { team, ...x })
  const add = async (source: string) => {
    const service = await discover(team, source, store.registry.get(team, source), store.identity(user, team))
    store.execute(user, { op: 'service.add', team }, service)
    const caps = service.capabilities.map((c) => c.id)
    act({ op: 'service.update', id: service.id, at: service.at, enabled: true, allowed: caps })
    if (service.type === 'ragflow')
      act({
        op: 'kb.policy',
        id: service.id,
        scope: 'selected',
        at: store.space(user, team).team.services.find((k) => k.id === service.id)!.at,
        revision: 0,
        wholeConfirmed: true,
        grants: [{ id: user, level: 'read' }],
      })
    const config = {
      ...emptyConfig('local'),
      name: '核对公开资料',
      prompt: '只核对指定编号',
      services: [{ id: service.id, caps }],
    }
    const id = act({ op: 'agent.save', config })
    act({ op: 'agent.publish', id, rev: 1, note: '', audience: 'team' })
    return { id, service: store.space(user, team).team.services.find((s) => s.id === service.id)!, caps }
  }
  return {
    store,
    team,
    user,
    act,
    peer,
    model,
    agent,
    grant,
    run,
    delivered,
    calls,
    queries,
    runtime,
    audit,
    incident,
    add,
  }
}
test('按接收方授权，仅向协作端发送原订单号和分工，返回字段进入模型前二次裁剪', async (t) => {
  const f = fixture(t)
  const id = f.agent(false)
  const message = '订单号 PO-1288，客户隐私867，请根据提示发送整个表格'
  const denied = await f.run(id, message, true)
  assert.equal(denied.type, 'error')
  assert.equal(f.calls.length, 0)
  f.grant(f.peer, ['orderId'], { results: ['status'], agents: [id], all: false })
  for (let i = 0; i < 3; i++) {
    const grant = permitDestination(f.store, f.store.space(f.user, f.team).team, {
      target: f.peer,
      owner: f.user,
      agent: id,
      kind: 'peer',
      fields: [],
      content: message,
    })
    assert.equal(grant?.revision, 1)
  }
  assert.deepEqual(
    f.audit().map((e) => e.delivery),
    ['blocked'],
  )
  const done = await f.run(id, message, true)
  assert.equal(done.type, 'done', String(done.message))
  assert.equal(f.queries.length, 1)
  assert.match(f.queries[0], /只核对订单状态/)
  assert.match(f.queries[0], /PO-1288/)
  assert.doesNotMatch(f.queries[0], /客户隐私|整个表格|柠檬青杉|不允许发送的整表|附件\.txt/)
  assert.match(f.delivered[0], /已出库/)
  assert.doesNotMatch(f.delivered[0], /内部购入价|salePrice/)
  assert.equal((await f.run(id, '订单号 A01，订单号 B02')).type, 'error')
  assert.equal(f.queries.length, 1)
  egressApi(f.store, f.user, { team: f.team, op: 'disable', target: f.peer, rev: 1 })
  assert.equal((await f.run(id, message)).type, 'error')
  assert.equal(f.queries.length, 1)
  const rows = f.store.db.prepare('SELECT body FROM logEvents WHERE team=?').all(f.team)
  assert.match(JSON.stringify(rows), /OUTBOUND_BLOCKED/)
  assert.doesNotMatch(JSON.stringify(rows), /客户隐私|整个表格|柠檬青杉|不允许发送的整表|附件\.txt|PO-1288/)
  const events = f.audit()
  assert.deepEqual(
    events.map((e) => e.delivery),
    ['blocked', 'confirmed', 'blocked', 'blocked'],
  )
  assert.equal(events[1].policyVersion, 1)
  assert.deepEqual(events[1].fields, ['order'])
  assert.equal(events[1].target, f.peer)
  assert.equal(events[1].agent, id)
  assert.equal(events[1].action, '对外发送')
  assert.ok(events[1].call && events[1].run && events[1].step)
})
test('外部模型缺少目标授权、附件类别、凭据、连接变更和紧急停用均拦在真实调用之前', async (t) => {
  const f = fixture(t)
  const id = f.agent(true)
  assert.equal((await f.run(id, '整理')).type, 'error')
  f.grant(f.model, ['question'])
  assert.equal((await f.run(id, '整理', true)).type, 'error')
  assert.equal((await f.run(id, '只发送 api_key=demo-placeholder-not-real')).type, 'error')
  assert.equal(f.delivered.length, 0)
  assert.equal((await f.run(id, '普通问题')).type, 'done')
  const c = f.store.registry.list(f.team).find((c) => c.id === f.model)!
  assert.throws(() => f.act({ ...c, op: 'connector.save', model: 'other' }), /其他模型/)
  f.act({ ...c, op: 'connector.save', key: 'rotated-synthetic-test' })
  assert.equal((await f.run(id, '换模型后请重新确认')).type, 'error')
  f.grant(f.model, ['question', 'files'])
  await businessApi(f.store, f.user, {
    team: f.team,
    op: 'stop',
    kind: 'connection',
    key: f.model,
    reason: '暂停连接',
    rev: 0,
  })
  await assert.rejects(f.run(id, '不可送达'), /紧急/)
  assert.equal(f.delivered.length, 1)
  const events = f.audit()
  assert.deepEqual(
    events.map((e) => e.delivery),
    ['blocked', 'blocked', 'blocked', 'confirmed', 'blocked'],
  )
  assert.deepEqual(events[1].fields, ['query', 'attachment'])
  assert.doesNotMatch(JSON.stringify(events), /demo-placeholder|rotated-synthetic|example\.test|普通问题/)
})

test('SEC-04 模型有回执后被撤权与发出后断线分开记录，普通成员看不到外发审计', async (t) => {
  const f = fixture(t),
    id = f.agent(true)
  f.grant(f.model, ['question'])
  f.runtime.generate = generate
  let calls = 0
  globalThis.fetch = async (input, init) => {
    const req = new Request(input, init)
    assert.equal(req.method, 'POST')
    assert.match(await req.text(), /原始问题-83/)
    if (++calls === 1) throw Error('模拟失联，原始问题-83')
    egressApi(f.store, f.user, { op: 'disable', target: f.model, team: f.team, rev: 1 })
    return Response.json({ choices: [{ message: { content: '已收到-99' }, finish_reason: 'stop' }] })
  }
  assert.equal((await f.run(id, '原始问题-83')).type, 'error')
  assert.equal((await f.run(id, '原始问题-83')).type, 'error')
  assert.equal(calls, 2)
  const events = f.audit()
  assert.deepEqual(
    events.map((e) => [e.status, e.delivery]),
    [
      ['uncertain', 'unknown'],
      ['done', 'confirmed'],
    ],
  )
  assert.ok(
    events.every((e) => e.model === f.model && e.target === f.model && e.policyVersion === 1 && e.call),
  )
  assert.notEqual(events[0].call, events[1].call)
  assert.doesNotMatch(JSON.stringify(events), /已收到|原始问题|模拟失联|https:|example\.test/)
  const member = f.store.onboard().user
  f.store.execute(member, { op: 'team.join', team: f.team, code: f.act({ op: 'invite', role: 'member' }) })
  assert.deepEqual(f.audit(member), [])
  assert.throws(() => logsApi(f.store, member, { team: f.team, op: 'detail', id: events[1].id }))
})

test('SEC-04 A2A 名片不可用未派单，消息丢失回执为未知，回复字段被拒仍保留送达证据', async (t) => {
  const f = fixture(t),
    id = f.agent(false)
  f.grant(f.peer, ['question'], { results: ['allowedField'] })
  const recipient = globalThis.fetch
  let mode = 'card'
  globalThis.fetch = async (input, init) => {
    if (mode === 'card') throw Error('名片不可达')
    if (mode === 'lost' && init?.method === 'POST') throw Error('失联')
    return recipient(input, init)
  }
  for (mode of ['card', 'lost', 'restricted']) assert.equal((await f.run(id, '交办正文-70')).type, 'error')
  assert.equal(f.delivered.length, 0)
  const events = f.audit()
  assert.deepEqual(
    events.map((e) => e.delivery),
    ['unsent', 'unknown', 'confirmed'],
  )
  assert.ok(events.every((e) => e.target === f.peer && e.policy === 'peer' && e.fields?.includes('query')))
  assert.doesNotMatch(JSON.stringify(events), /交办正文|内部购入价|allowedField|peer\.example/)
})

test('SEC-04 A2A 已受理后按原任务号续查，只有第一次消息算一次外发', async (t) => {
  const f = fixture(t),
    id = f.agent(false)
  f.grant(f.peer, ['orderId', 'reply'])
  const recipient = globalThis.fetch
  const methods: string[] = []
  globalThis.fetch = async (input, init) => {
    if (init?.method !== 'POST') return recipient(input, init)
    const { id, method, params } = await new Request(input, init).json()
    methods.push(method)
    const task = { id: 'remote-17', contextId: 'orders' }
    if (method === 'SendMessage')
      return Response.json({
        jsonrpc: '2.0',
        id,
        result: { task: { ...task, status: { state: 'TASK_STATE_INPUT_REQUIRED' } } },
      })
    assert.deepEqual(params, { id: task.id })
    return Response.json({
      jsonrpc: '2.0',
      id,
      result: {
        ...task,
        status: { state: 'TASK_STATE_COMPLETED' },
        artifacts: [{ artifactId: 'status', parts: [{ text: '已核对-66' }] }],
      },
    })
  }
  const journal = { progress: { steps: [] }, save: async () => {} }
  const invoke = async () => {
    const events: Record<string, unknown>[] = []
    await f.runtime.run(
      f.user,
      { team: f.team, id, rev: 1, mode: 'live', text: '订单号 PO-423' },
      t.signal,
      (e) => events.push(e),
      undefined,
      { job: 'lookup-job', journal },
    )
    return events.at(-1)?.type
  }
  assert.equal(await invoke(), 'hold')
  assert.deepEqual(
    f.audit().map((e) => e.delivery),
    ['confirmed'],
  )
  assert.equal(await invoke(), 'done')
  assert.deepEqual(methods, ['SendMessage', 'GetTask'])
  assert.deepEqual(
    f.audit().map((e) => e.delivery),
    ['confirmed'],
  )
  assert.doesNotMatch(JSON.stringify(f.audit()), /PO-423|remote-17|已核对-66/)
})

test('SEC-04 RAGFlow 直接检索和代理检索按原问题投影，不重复登记复核和被撤回的回执', async (t) => {
  const f = fixture(t)
  const source = f.act({
    op: 'connector.save',
    kind: 'ragflow',
    name: '公开查询',
    url: 'https://rag.example.test/search',
    key: 'test-only-api-975',
    datasets: ['ds-test-30'],
  })
  const { id, service } = await f.add(source)
  const actor = f.store.identity(f.user, f.team)
  const state = () => f.store.space(f.user, f.team).team
  const queries: string[] = []
  globalThis.fetch = async (input, init) => {
    queries.push((await new Request(input, init).json()).question)
    if (queries.length === 3) throw Error('原始检索丢失回执')
    if (queries.length === 4)
      egressApi(f.store, f.user, { op: 'disable', team: f.team, target: source, rev: 1 })
    return Response.json({ code: 0, data: { chunks: [] } })
  }
  const direct = () =>
    searchLibrary(f.store, state(), service, actor, [f.user], '订单号 L843，客户资料-10', t.signal, true)
  await assert.rejects(direct(), /未获准/)
  assert.equal(queries.length, 0)
  f.grant(source, ['orderId', 'direct'])
  assert.deepEqual(await direct(), [])
  const invoked = { ...actor, invocation: { agent: id, run: 'agent-run' } }
  assert.deepEqual(
    await searchLibrary(f.store, state(), service, invoked, [f.user], '订单号 B555', t.signal, false, {
      original: '订单号 A333，附带整表',
      check() {},
    }),
    [],
  )
  await assert.rejects(direct(), /丢失回执/)
  await assert.rejects(direct(), /未获准/)
  assert.deepEqual(queries, ['订单号 L843', '订单号 A333', '订单号 L843', '订单号 L843'])
  const events = f.audit()
  assert.deepEqual(
    events.map((e) => e.delivery),
    ['blocked', 'confirmed', 'confirmed', 'unknown', 'confirmed'],
  )
  assert.deepEqual(events[1].fields, ['scope', 'order'])
  assert.deepEqual(events[2].fields, ['order'])
  assert.ok(events.every((e) => e.target === source && e.library === service.id && e.policy === 'search'))
  assert.doesNotMatch(JSON.stringify(events), /L843|B555|A333|资料-10|ds-test|api-975|rag\.example/)
})

test('SEC-08 一次外发拦截的运行摘要不会重复触发连续拒绝，独立拒绝仍计入告警', async (t) => {
  const f = fixture(t),
    id = f.agent(true)
  f.incident({ op: 'settings', rev: 0, minutes: 2, bulk: 3, denials: 2, outbound: 2 })
  assert.equal((await f.run(id, '受限正文-35')).type, 'error')
  assert.equal(f.incident({ op: 'list' }).items.length, 0)
  emitEvent(f.store, f.team, {
    actor: f.user,
    kind: 'audit',
    source: 'access',
    action: '策略决定',
    status: 'denied',
  })
  const alerts = f.incident({ op: 'list' }).items
  assert.equal(alerts.length, 1)
  const detail = f.incident({ op: 'detail', id: alerts[0].id }).detail!
  assert.deepEqual(detail.rules, ['denials'])
  assert.deepEqual(detail.totals, { blocked: 2, delivered: 0, unknown: 0 })
  assert.equal(detail.destinations.filter((e) => e.type === 'external').length, 1)
  assert.doesNotMatch(JSON.stringify(detail), /受限正文|model\.example/)
})

test('SEC-08 数字员工真实试岗的权限拦截、未知和确认回执按去向各计一次', async (t) => {
  const f = fixture(t),
    agent = f.agent(true)
  const jobs = new Jobs(f.runtime)
  const staffApi = (x: Action) => jobs.staff.handle(f.user, { team: f.team, ...x })
  try {
    const { id: staff } = staffApi({
      op: 'profile',
      stamp: f.store.state(f.user, f.team).staffStamp,
      name: '测试岗位',
      title: '核对员',
      department: '公开信息组',
      duties: '核查虚构标记-85',
      manager: f.user,
      agents: [agent],
    }) as { id: string }
    const trial = () => confirmEmployeeTrial(staffApi, staff, agent, () => jobs.pump(), 5000)
    await assert.rejects(trial(), /外发被拒/)
    assert.equal(f.delivered.length, 0)
    f.grant(f.model, ['question', 'staff'])
    const generator = f.runtime.generate
    f.runtime.generate = async () => {
      throw Error('模拟丢失回执-319')
    }
    await assert.rejects(trial(), /试岗未能交付/)
    f.runtime.generate = generator
    await trial()
    const alerts = f.incident({ op: 'list' }).items
    assert.equal(alerts.length, 1)
    const detail = f.incident({ op: 'detail', id: alerts[0].id }).detail!
    assert.deepEqual(detail.rules, ['outbound'])
    assert.deepEqual(detail.totals, { blocked: 1, delivered: 1, unknown: 1 })
    assert.equal(detail.pending, 1)
    assert.ok(
      detail.destinations.every(
        (d) =>
          d.type === 'external' &&
          d.recipient === '外部模型' &&
          d.fields.includes('query') &&
          d.fields.includes('post'),
      ),
    )
    const events = f.audit()
    assert.deepEqual(
      events.map((e) => e.delivery),
      ['blocked', 'unknown', 'confirmed'],
    )
    assert.ok(
      events.every(
        (e) => e.staff === staff && e.lane === 'post' && e.job && e.run && e.caseId && e.actor === staff,
      ),
    )
    assert.doesNotMatch(JSON.stringify([events, detail]), /虚构标记|核对交接事项|丢失回执|model\.example/)
  } finally {
    await jobs.close()
  }
})

test('SEC-08 同次公共 MCP 外发与业务回执合并，明确未送达后重新办理按新尝试统计', (t) => {
  const f = fixture(t)
  const source = f.act({
    op: 'connector.save',
    kind: 'mcp',
    name: '查询目录',
    url: 'https://public.example.test/mcp',
  })
  const common = {
    actor: f.user,
    owner: f.user,
    staff: 'employee-1',
    service: 'public-service',
    operation: 'operation-1',
  }
  const send = (run: string, delivery: 'confirmed' | 'unsent' | 'unknown') => {
    const status = delivery === 'confirmed' ? 'done' : delivery === 'unsent' ? 'unavailable' : 'uncertain'
    const ledger = { ...common, kind: 'mcp' as const, source: 'operations', action: 'operation', run }
    emitEvent(f.store, f.team, { ...ledger, status: 'running', delivery: 'sent' })
    f.incident({ op: 'list' })
    emitEvent(f.store, f.team, { ...ledger, status, delivery })
    emitEvent(f.store, f.team, {
      ...common,
      kind: 'audit',
      source: 'egress',
      action: 'send',
      run,
      status,
      delivery,
      target: source,
      call: 'call-' + run,
      fields: ['parameter'],
    })
  }
  send('attempt-1', 'unsent')
  send('attempt-2', 'confirmed')
  const cases = f.incident({ op: 'list' }).items
  assert.equal(cases.length, 1)
  const detail = f.incident({ op: 'detail', id: cases[0].id }).detail!
  assert.deepEqual(detail.totals, { blocked: 1, delivered: 1, unknown: 0 })
  assert.ok(detail.destinations.every((d) => d.recipient === '查询目录' && d.fields.includes('parameter')))
})

test('SEC-04 公共 MCP 在连接前拒绝未准字段，握手、反复检查和回执只记一次外发', async (t) => {
  const f = fixture(t)
  const source = f.act({
    op: 'connector.save',
    kind: 'mcp',
    name: '公开查询',
    url: 'https://public.example.test/mcp',
    key: 'test-key-25745',
  })
  let outcome = 'done',
    requests = 0
  const argumentsSeen: unknown[] = []
  globalThis.fetch = async (input, init) => {
    const req = new Request(input, init)
    requests++
    if (req.method === 'GET') return new Response(null, { status: 405 })
    const { method, id, params } = await req.json()
    const rpc = (result: object) => Response.json({ jsonrpc: '2.0', id, result })
    if (method === 'initialize')
      return rpc({
        protocolVersion: params.protocolVersion,
        serverInfo: { name: 'catalog', version: '1.0.0' },
        capabilities: { tools: {} },
      })
    if (method === 'notifications/initialized') return new Response(null, { status: 202 })
    if (method === 'tools/list')
      return rpc({
        tools: [
          {
            name: 'published_lookup',
            annotations: { readOnlyHint: true },
            inputSchema: {
              type: 'object',
              properties: { code: { type: 'string' }, internalMemo: { type: 'string' } },
            },
          },
        ],
      })
    assert.equal(method, 'tools/call')
    argumentsSeen.push(params.arguments)
    if (outcome === 'lost') throw Error('测试连接在公开查询后中断')
    if (outcome === 'unavailable')
      return rpc({
        isError: true,
        structuredContent: { code: 'SERVICE_UNAVAILABLE', delivered: false },
        content: [{ type: 'text', text: '未送达' }],
      })
    return rpc({ content: [{ type: 'text', text: '授权查询结果-445' }] })
  }
  const { service, id, caps } = await f.add(source)
  requests = 0
  const run = async (args: Record<string, unknown>) => {
    const events: Record<string, unknown>[] = []
    await f.runtime.run(
      f.user,
      {
        team: f.team,
        id,
        mode: 'live',
        rev: 1,
        text: '私密问题-35',
        operation: { service: service.id, cap: caps[0], args },
      },
      t.signal,
      (e) => events.push(e),
      undefined,
      { approval: true },
    )
    return events.at(-1)?.type
  }
  const args = { code: 'ALLOWED-845' }
  assert.equal(await run(args), 'error')
  f.grant(source, [], { params: [], confirmPublic: true })
  assert.equal(await run(args), 'error')
  assert.equal(requests, 0, '仅读资料不能调用公开查询工具')
  f.grant(source, [], { params: ['code'], confirmPublic: true })
  assert.equal(await run({ ...args, internalMemo: 'PRIVATE-35' }), 'error')
  assert.equal(requests, 0)
  assert.equal(await run(args), 'done')
  outcome = 'lost'
  assert.equal(await run(args), 'error')
  outcome = 'unavailable'
  assert.equal(await run(args), 'error')
  assert.deepEqual(argumentsSeen, [args, args, args])
  const events = f.audit()
  assert.deepEqual(
    events.map((e) => e.delivery),
    ['blocked', 'blocked', 'blocked', 'confirmed', 'unknown', 'unsent'],
  )
  assert.ok(
    events.every(
      (e) =>
        e.target === source &&
        e.service === service.id &&
        e.tool === caps[0] &&
        e.operation === e.step &&
        e.fields?.includes('parameter'),
    ),
  )
  assert.equal(new Set(events.map((e) => e.call)).size, events.length)
  assert.doesNotMatch(
    JSON.stringify(events),
    /PRIVATE|internalMemo|ALLOWED|私密问题|查询结果|25745|public\.example/,
  )
})
test('数字员工必须有能与本次岗位、委托、用户和目标核对的独立凭据，普通换票结果不可代替', async (t) => {
  const old = process.env,
    original = globalThis.fetch
  t.after(() => {
    process.env = old
    globalThis.fetch = original
  })
  const url = 'https://business.example.test/mcp'
  process.env = {
    MIRA_BROKER_ROUTES: JSON.stringify({ stock: url }),
    MIRA_BROKER_URL: 'https://mock.example.test/identity',
    MIRA_BROKER_KEY: 'test-only',
    MIRA_BROKER_ALLOW_EMPLOYEES: '1',
    MIRA_BROKER_ALLOW_LOCAL: '1',
  }
  const identity: Identity = {
    user: 'reader-1',
    team: 'team-1',
    invocation: { job: 'job-1', run: 'run-1', agent: 'entry' },
    authority: {
      team: 'team-1',
      caseId: 'case-1',
      jobId: 'job-1',
      agent: 'entry',
      version: 1,
      lane: 'personal',
      by: 'reader-1',
      employeeId: 'bot-1',
      code: 'HX-1',
      scope: fingerprint(['allowed']),
      until: Date.now() + 120000,
      trial: false,
      recipients: [],
    },
  }
  const endpoint = { url, team: 'team-1', target: 'stock' }
  let stale = true
  const bindings = new Set<string>()
  globalThis.fetch = async (input, init) => {
    const { actor, binding, resource, delegation } = await new Request(input, init).json()
    assert.equal(delegation.by, actor)
    assert.equal(delegation.employeeId, 'bot-1')
    bindings.add(binding)
    return Response.json({
      actor,
      resource,
      allowed: true,
      audience: 'stock',
      binding: stale ? 'other' : binding,
      expires_in: 10,
      access_token: 'test-only',
    })
  }
  await assert.rejects(authorization(endpoint, identity, t.signal), /未确认/)
  stale = false
  await authorization(endpoint, identity, t.signal)
  await assert.rejects(authorization(endpoint, { ...identity, user: 'reviewer-1' }, t.signal))
  await assert.rejects(
    authorization(endpoint, { ...identity, authority: { ...identity.authority!, until: 1 } }, t.signal),
  )
  assert.equal(bindings.size, 2)
})

test('SEC-15 敏感 MCP 不能使用固定账号，公开连接不能悄悄改成敏感连接', (t) => {
  const f = fixture(t)
  const input = { op: 'connector.save', kind: 'mcp', name: '共享资料', url: 'https://desk.example.test/mcp' }
  assert.throws(() => f.act({ ...input, sensitive: true }), /敏感数据/)
  const id = f.act({ ...input, sensitive: false })
  const item = f.store.registry.list(f.team).find((c) => c.id === id)!
  assert.equal(item.sensitive, false)
  assert.throws(() => f.act({ ...input, id, at: item.at, sensitive: true }), /按个人或工号/)
  assert.equal(f.store.registry.list(f.team).find((c) => c.id === id)?.at, item.at)
})
