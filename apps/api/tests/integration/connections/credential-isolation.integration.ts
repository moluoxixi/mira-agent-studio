import assert from 'node:assert/strict'
import test, { type TestContext } from 'node:test'
import { emptyConfig, type Action } from '@mira/domain/types'
import type { ActionSummary } from '@mira/contracts/execution'

const issuer = 'https://sso.example.test'
const url = 'https://inventory.example.test/mcp'
type Stage = '换票' | 'MCP'
type Scenario = '两名用户' | '同账号双会话' | '注销'

// 两次请求都到达指定阶段后，测试才决定返回顺序。
function gate() {
  let arrive!: () => void, release!: () => void
  const entered = new Promise<void>((resolve) => (arrive = resolve))
  const blocked = new Promise<void>((resolve) => (release = resolve))
  return {
    entered,
    release,
    wait() {
      arrive()
      return blocked
    },
  }
}

function inventory(t: TestContext, pause: () => Promise<void> | undefined) {
  const calls: { id: string; code: string; auth: string | null }[] = []
  const credentials = new Set<string | null>()
  const originalFetch = globalThis.fetch
  t.after(() => {
    globalThis.fetch = originalFetch
  })
  globalThis.fetch = async (input, init) => {
    const req = new Request(input, init)
    assert.equal(req.url, url)
    const auth = req.headers.get('authorization')
    credentials.add(auth)
    if (req.method === 'GET') return new Response(null, { status: 405 })
    const { id, method, params } = await req.json()
    const rpc = (result: object) => Response.json({ jsonrpc: '2.0', id, result })
    if (method === 'initialize')
      return rpc({
        protocolVersion: params.protocolVersion,
        serverInfo: { name: 'inventory', version: '1.0.0' },
        capabilities: { tools: {} },
      })
    if (method === 'notifications/initialized') return new Response(null, { status: 202 })
    if (method === 'tools/list') {
      const inputSchema = { type: 'object', properties: { code: { type: 'string' } }, required: ['code'] }
      return rpc({ tools: [{ name: 'lookup_stock', annotations: { readOnlyHint: true }, inputSchema }] })
    }
    assert.equal(method, 'tools/call')
    calls.push({ id: params._meta['mira.local/operationId'], code: params.arguments.code, auth })
    await pause()
    // 只按对端收到的凭证返回门店标记，不从商品编码或请求次序推断身份。
    const text = auth === 'Bearer grant-red' ? 'stock-east' : auth === 'Bearer grant-blue' ? 'stock-west' : ''
    return rpc({ content: [{ type: 'text', text }] })
  }
  return { calls, credentials }
}

async function fixture(t: TestContext, scenario: Scenario, pause: () => Promise<void> | undefined) {
  // 服务端模块在加载时读取配置。只提供虚构的企业登录和一个固定受众。
  const env = process.env
  t.after(() => {
    process.env = env
  })
  process.env = {
    MIRA_OIDC_ISSUER: issuer,
    MIRA_OIDC_CLIENT_ID: 'fixture-app',
    MIRA_OIDC_CLIENT_SECRET: 'fixture-client-secret',
    MIRA_KEYCLOAK_ROUTES: JSON.stringify({ stock: url }),
  }
  const { Store } = await import('../../../src/infrastructure/storage/store.ts')
  const { Runtime } = await import('../../../src/modules/runtime/runtime.ts')
  const { discover } = await import('../../../src/modules/mcp/mcp.ts')
  const { digest } = await import('../../../src/domain/core.ts')
  const db = new Store(':memory:', () => [
    { id: 'local', provider: 'local', name: 'fixture', context: 8192, ready: true },
  ])
  t.after(() => db.db.close())
  const owner = db.onboard().user
  const team = db.profile(owner).teams[0].id
  const act = (x: Action) => db.execute(owner, { team, ...x }) as string
  const source = act({ op: 'connector.save', kind: 'mcp', name: '库存', url, target: 'stock' })
  const service = await discover(team, source, db.registry.get(team, source), {
    team,
    user: owner,
    subject: 'catalog',
    exchange: async () => 'fixture-catalog',
  })
  db.execute(owner, { op: 'service.add', team }, service)
  const cap = service.capabilities[0].id
  act({ op: 'service.update', id: service.id, at: service.at, enabled: true, allowed: [cap] })
  const config = {
    ...emptyConfig('local'),
    name: '库存助手',
    prompt: '回答库存',
    services: [{ id: service.id, caps: [cap] }],
  }
  const id = act({ op: 'agent.save', config })
  act({ op: 'agent.publish', id, rev: 1, audience: 'team', note: '' })
  const inputs: { text: string; body: string }[] = []
  const exchanges: string[] = []
  const runtime = new Runtime(db, async (g) => {
    inputs.push({ text: g.text, body: JSON.stringify(g) })
    return { text: g.system.match(/stock-(east|west)/)?.[0] || '', tokens: 4 }
  })

  const invite = () => act({ op: 'invite', role: 'member' })
  const a = db.federated(issuer, 'alice', '甲', invite())
  const b =
    scenario === '两名用户'
      ? db.federated(issuer, 'bob', '乙', invite())
      : db.federated(issuer, 'alice', '甲')
  assert.equal(a.user === b.user, scenario !== '两名用户')
  assert.notEqual(a.token, b.token)
  if (a.user === b.user)
    act({
      op: 'quota.save',
      scope: 'member',
      id: a.user,
      concurrent: 2,
      calls: 0,
      tokens: 0,
      cost: 0,
      rpm: 0,
    })

  function task(session: typeof a, code: string, grant: string, marker: string) {
    const { token, user } = session
    db.rememberGrant(token, user, Date.now() + 60000, async (audience) => {
      exchanges.push(code + '/' + audience)
      await pause()
      return grant
    })
    const events: Record<string, unknown>[] = []
    const operation = { service: service.id, cap, args: { code } }
    // 模拟已审批的运行，不额外注入 HTTP 会话检查，专门验证 Store 在换票后的复核。
    const run = () =>
      runtime.run(
        user,
        { team, id, mode: 'live', rev: 1, text: code, operation, confirmed: true },
        t.signal,
        (e) => events.push(e),
        undefined,
        { login: digest(token), approval: true },
      )
    return { user, token, code, grant, marker, events, run }
  }
  const first = task(a, 'SKU-101', 'grant-red', 'stock-east')
  const second = task(b, 'SKU-202', 'grant-blue', 'stock-west')
  return { db, owner, team, id, first, second, inputs, exchanges }
}

async function exercise(t: TestContext, scenario: Scenario, stage: Stage) {
  const gates = [gate(), gate()]
  const pending: Promise<void>[] = []
  t.after(async () => {
    for (const g of gates) g.release()
    await Promise.allSettled(pending)
  })
  let arrivals = 0
  const pause = (at: Stage) => (stage === at ? gates[arrivals++].wait() : undefined)
  const { calls, credentials } = inventory(t, () => pause('MCP'))
  const { db, owner, team, id, first, second, inputs, exchanges } = await fixture(t, scenario, () =>
    pause('换票'),
  )
  credentials.clear() // 单独核对两次运行，不计入登记服务时的能力发现。
  for (const [i, item] of [first, second].entries()) {
    const done = item.run()
    pending.push(done)
    await Promise.race([gates[i].entered, done])
    assert.equal(arrivals, i + 1, '未到达' + stage + '，运行事件 ' + JSON.stringify(item.events))
  }
  const logout = scenario === '注销'
  if (logout) {
    db.logout(first.token)
    assert.equal(db.session(first.token), undefined)
    assert.equal(db.session(second.token), second.user)
  }
  gates[1].release()
  await pending[1]
  assert.equal(second.events.at(-1)?.type, 'done', String(second.events.at(-1)?.message))
  assert.equal(db.runs(team).filter((r) => r.status === 'running').length, 1)
  gates[0].release()
  await pending[0]

  const successful = logout ? [second] : [second, first]
  const received = stage === 'MCP' ? [first, second] : successful
  assert.deepEqual(exchanges, ['SKU-101/stock', 'SKU-202/stock'])
  assert.deepEqual(credentials, new Set(successful.map((item) => 'Bearer ' + item.grant)))
  assert.equal(new Set(calls.map((c) => c.id)).size, successful.length)
  assert.deepEqual(
    calls,
    received.map(({ events, code, grant }) => ({
      id: (events.find((e) => e.type === 'step')!.action as ActionSummary).id,
      code,
      auth: 'Bearer ' + grant,
    })),
  )
  assert.deepEqual(
    inputs.map((g) => g.text),
    successful.map((item) => item.code),
  )
  for (const [i, item] of successful.entries()) {
    assert.ok(inputs[i].body.includes(item.marker))
    assert.equal(item.events.at(-1)?.type, 'done')
    assert.equal(item.events.at(-1)?.text, item.marker)
  }
  if (logout) {
    assert.equal(first.events.at(-1)?.type, 'error')
    assert.match(String(first.events.at(-1)?.message), /企业登录已失效/)
  }
  const runs = db.runs(team)
  assert.equal(runs.length, 2)
  for (const [item, other] of [
    [first, second],
    [second, first],
  ]) {
    const run = runs.find((r) => r.id === item.events[0].id)
    assert.equal(run?.agentId, id)
    assert.equal(run?.user, item.user)
    assert.equal(run?.status, successful.includes(item) ? 'done' : 'error')
    const visible = JSON.stringify([item.events, inputs.find((g) => g.text === item.code)])
    assert.ok(!visible.includes(other.code) && !visible.includes(other.marker))
  }
  const output = JSON.stringify([inputs, first.events, second.events, runs, db.state(owner, team)])
  for (const secret of [
    first.token,
    second.token,
    first.grant,
    second.grant,
    'fixture-catalog',
    'fixture-client-secret',
  ])
    assert.ok(!output.includes(secret), '模型、事件、运行记录或工作台含凭证明文')
}

for (const scenario of ['两名用户', '同账号双会话'] as const)
  for (const stage of ['换票', 'MCP'] as const)
    test(`SEC-12 同一助手 · ${scenario} · ${stage}后发先返时凭证和结果隔离`, { timeout: 10000 }, (t) =>
      exercise(t, scenario, stage),
    )
test('SEC-12 同账号换票中注销首个会话，另一会话先完成，迟到凭证不能调用 MCP', { timeout: 10000 }, (t) =>
  exercise(t, '注销', '换票'),
)
