import test from 'node:test'
import assert from 'node:assert/strict'
import type { Action } from '@mira/domain/types'
import type { LogPage } from '@mira/domain/logs'

test('SEC-04 静态公共 MCP 只对登记团队开放，读取资源前授权，按身份授权的服务不列为公共接收方', async (t) => {
  const team = 'preset-team'
  const env = process.env
  const original = globalThis.fetch
  t.after(() => {
    process.env = env
    globalThis.fetch = original
  })
  // Static connectors are configured once, before the server module loads.
  process.env = {
    MIRA_MCP: JSON.stringify([
      { name: '公共目录', url: 'https://public.example.test/mcp', teams: [team] },
      { name: '个人查询', url: 'https://staff.example.test/mcp', teams: [team], target: 'staff' },
      { name: '其他团队', url: 'https://other.example.test/mcp', teams: ['another'] },
    ]),
  }
  const { Store } = await import('../../../src/infrastructure/storage/store.ts')
  const { Runtime } = await import('../../../src/modules/runtime/runtime.ts')
  const { emptyConfig } = await import('@mira/domain/types')
  const { egressApi } = await import('../../../src/modules/connections/egress.ts')
  const { discover } = await import('../../../src/modules/mcp/mcp.ts')
  const { logsApi } = await import('../../../src/modules/logs/logs.ts')
  const store = new Store(':memory:', () => [
    { id: 'local', name: '模拟本机', provider: 'local', ready: true, context: 8192 },
  ])
  t.after(() => store.db.close())
  const { user } = store.onboard()
  const base = store.space(user, store.profile(user).teams[0].id).team
  store.db.prepare('INSERT INTO spaces VALUES(?,?)').run(team, JSON.stringify({ ...base, id: team }))
  const act = (x: Action) => store.execute(user, { ...x, team }) as string
  const targets = egressApi(store, user, { team, op: 'list' }).targets.filter((d) => d.kind === 'public')
  assert.deepEqual(
    targets.map((d) => d.name),
    ['公共目录'],
  )
  const target = targets[0].id
  const uri = 'mira://directory/handbook'
  const methods: string[] = []
  globalThis.fetch = async (input, init) => {
    const req = new Request(input, init)
    assert.equal(req.url, 'https://public.example.test/mcp')
    if (req.method === 'GET') return new Response(null, { status: 405 })
    const { method, id, params } = await req.json()
    methods.push(method)
    const rpc = (result: object) => Response.json({ jsonrpc: '2.0', id, result })
    if (method === 'initialize')
      return rpc({
        protocolVersion: params.protocolVersion,
        serverInfo: { name: 'directory', version: '1.0.0' },
        capabilities: { resources: {} },
      })
    if (method === 'notifications/initialized') return new Response(null, { status: 202 })
    if (method === 'resources/list') return rpc({ resources: [{ name: '公开资料', uri }] })
    assert.equal(method, 'resources/read')
    assert.deepEqual(params, { uri })
    return rpc({ contents: [{ uri, text: '模拟的资料正文' }] })
  }
  const service = await discover(team, target)
  store.execute(user, { op: 'service.add', team }, service)
  const caps = service.capabilities.map((cap) => cap.id)
  act({ op: 'service.update', id: service.id, at: service.at, enabled: true, allowed: caps })
  const config = {
    ...emptyConfig('local'),
    name: '资源查询',
    prompt: '核对资料',
    services: [{ id: service.id, caps }],
  }
  const id = act({ op: 'agent.save', config })
  act({ op: 'agent.publish', id, rev: 1, note: '', audience: 'team' })
  const runtime = new Runtime(store, async () => ({ text: '已核对', tokens: 1 }))
  const run = async () => {
    const events: Record<string, unknown>[] = []
    await runtime.run(user, { team, id, rev: 1, mode: 'live', text: '模拟的问题正文' }, t.signal, (e) =>
      events.push(e),
    )
    return events.at(-1)?.type
  }
  methods.length = 0
  assert.equal(await run(), 'error')
  assert.deepEqual(methods, [])
  egressApi(store, user, {
    op: 'save',
    team,
    target,
    agents: [id],
    fields: [],
    confirm: true,
    confirmPublic: true,
    params: [],
    rev: 0,
    until: Date.now() + 60000,
  })
  assert.equal(await run(), 'done')
  assert.equal(methods.filter((s) => s === 'resources/read').length, 1)
  const events = (logsApi(store, user, { team, op: 'list', source: 'egress' }) as LogPage).items
  assert.deepEqual(
    events.map((e) => e.delivery),
    ['confirmed', 'blocked'],
  )
  assert.ok(events.every((e) => e.fields?.includes('metadata') && e.target === target))
  assert.doesNotMatch(JSON.stringify(events), /模拟的|handbook|public\.example|\/\/directory/)
})
