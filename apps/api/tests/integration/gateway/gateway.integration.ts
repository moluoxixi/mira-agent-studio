import assert from 'node:assert/strict'
import test, { type TestContext } from 'node:test'
import { createServer } from 'node:http'
import { once } from 'node:events'
import type { AddressInfo } from 'node:net'
import { Client } from '@modelcontextprotocol/sdk/client/index.js'
import { StreamableHTTPClientTransport } from '@modelcontextprotocol/sdk/client/streamableHttp.js'
import { ResultSchema } from '@modelcontextprotocol/sdk/types.js'
import type { Action } from '@mira/domain/types'
import type { Role } from '@mira/contracts/identity'
import type { Endpoint } from '@mira/domain/web'
import type { GatewayCap, Principal } from '@mira/domain/gateway'
import { Store } from '../../../src/infrastructure/storage/store.ts'
import { discover, fetchContext } from '../../../src/modules/mcp/mcp.ts'
import { application } from '../../../src/bootstrap/http.ts'
import { gatewayApi, issueGatewayDemo, initGateway } from '../../../src/modules/gateway/gateway.ts'
import { gatewayLab, receiveGatewayErp } from '../../../src/modules/gateway/gateway-business.ts'
import { day } from '../../../src/modules/gateway/gateway-data.ts'

type Credentials = ReturnType<typeof issueGatewayDemo>
async function lab(t: TestContext) {
  const original = process.env
  process.env = { PATH: original.PATH }
  t.after(() => {
    process.env = original
  })
  const store = new Store(':memory:', () => [])
  initGateway(store.db)
  const owner = store.onboard().user
  const team = store.profile(owner).teams[0].id
  function join(role: Role, id = team) {
    const person = store.onboard().user
    const code = store.execute(owner, { op: 'invite', team: id, role })
    store.execute(person, { op: 'team.join', code })
    return person
  }
  const editor = join('editor'),
    publisher = join('publisher'),
    member = join('member')
  const server = await application(store)
  server.listen(0, '127.0.0.1')
  await once(server, 'listening')
  const base = 'http://127.0.0.1:' + (server.address() as AddressInfo).port
  t.after(async () => {
    await server.dispose()
    store.db.close()
  })
  const api = (x: Action, user = owner) => gatewayApi(store, user, { team, ...x })
  const setup = (overrides: Record<string, unknown> = {}) =>
    api({
      op: 'configure',
      enabled: true,
      enterprise: 'east',
      department: '采购',
      owner,
      reviewers: [publisher],
      approvers: [publisher],
      ...overrides,
    })
  let index = 0
  const apply = async (
    principal: Principal,
    requested: GatewayCap[],
    extra: Record<string, unknown> = {},
    user = editor,
  ) => {
    const state = await api(
      {
        op: 'apply',
        name: '应用' + ++index,
        service: 'inventory',
        principal,
        audience: principal === 'supplier' ? 'partner' : 'named',
        origin: 'west',
        transport: 'direct',
        receiver: 'self',
        expires: Date.now() + day * 60,
        requested,
        ...extra,
      },
      user,
    )
    return state.space.grants.at(-1)!
  }
  const approve = async (id: string, approved: GatewayCap[], listed = approved, user = owner) =>
    (await api({ op: 'review', id, approve: true, approved, listed }, user)).space.grants.find(
      (g) => g.id === id,
    )!
  const request = async (principal: Principal, caps: GatewayCap[], extra: Record<string, unknown> = {}) => {
    const g = await apply(principal, caps, extra)
    return approve(g.id, caps)
  }
  const issue = (id: string, version?: number) => issueGatewayDemo(store, team, id, version)
  const rpc = async (c: Pick<Credentials, 'path' | 'headers'>, method: string, params: object = {}) => {
    const res = await fetch(base + c.path, {
      method: 'POST',
      headers: { ...c.headers, 'Content-Type': 'application/json' },
      body: JSON.stringify({ jsonrpc: '2.0', id: 1, method, params }),
    })
    const body = await res.json()
    return { status: res.status, call: res.headers.get('x-mira-call'), ...body }
  }
  const tool = (
    c: Pick<Credentials, 'path' | 'headers'>,
    name = 'lookup_stock',
    args: object = { code: 'A01' },
  ) => rpc(c, 'tools/call', { name, arguments: args })
  return {
    store,
    owner,
    editor,
    publisher,
    member,
    team,
    base,
    api,
    setup,
    apply,
    approve,
    request,
    issue,
    rpc,
    tool,
    join,
  }
}

test('SEC-07/15 默认关闭，独立审批只批准申请子集，管理与业务数据隔离', async (t) => {
  const { api, setup, apply, approve, editor, publisher, member, issue, tool, store, team } = await lab(t)
  assert.equal((await api({ op: 'list' })).space.enabled, false)
  await assert.rejects(api({ op: 'list' }, member), /编辑者/)
  await assert.rejects(api({ op: 'configure' }, publisher), /管理员/)
  await setup({ enabled: false })
  await assert.rejects(apply('shared', ['lookup_cost']), /共享账号/)
  const g = await apply('finance', ['lookup_stock', 'lookup_cost', 'handbook'], {}, publisher)
  await assert.rejects(approve(g.id, ['lookup_stock'], undefined, publisher), /自批/)
  await assert.rejects(approve(g.id, ['attachment']), /超出/)
  await approve(g.id, ['lookup_stock'], ['lookup_stock', 'handbook'])
  assert.throws(() => issue(g.id))
  const view = await setup()
  assert.deepEqual(view.previews[0].approved, ['lookup_stock'])
  assert.deepEqual(view.previews[0].listed, ['lookup_stock', 'handbook'])
  assert.equal((await api({ op: 'list' }, editor)).space.apps.length, 0)
  const token = issue(g.id)
  assert.equal((await tool(token)).result.structuredContent.stock, 16)
  assert.ok((await tool(token, 'lookup_cost')).error)
  const probe = await api({ op: 'probe', id: g.id })
  assert.deepEqual(probe.probe?.tools, ['lookup_stock'])
  assert.equal(probe.probe?.resources.length, 1)
  assert.ok(probe.space.grants[0].verified)
  assert.ok(!JSON.stringify(probe).includes(token.headers.authorization))
  assert.ok(!JSON.stringify(probe).includes('\"cost\"'))
  const other = await apply('lin', ['lookup_stock'])
  await approve(other.id, ['lookup_stock'])
  await assert.rejects(api({ op: 'batch', action: 'revoke', ids: [g.id, 'missing'] }))
  assert.equal((await tool(token)).result.structuredContent.stock, 16)
  await api({ op: 'batch', action: 'revoke', ids: [g.id] })
  assert.ok((await tool(token)).error)
  assert.equal((await tool(issue(other.id))).result.structuredContent.stock, 29)
  const renewal = await apply('finance', ['lookup_stock', 'lookup_cost'], { replaces: g.id }, publisher)
  assert.throws(() => issue(renewal.id))
  await approve(renewal.id, ['lookup_cost'])
  assert.throws(() => issue(g.id))
  assert.equal((await tool(issue(renewal.id), 'lookup_cost')).result.structuredContent.cost, 3600)
  assert.equal(store.db.prepare('SELECT count(*) AS n FROM gatewaySpaces WHERE team=?').get(team)?.n, 1)
})

test('SEC-09/10 真实 SDK 与 Mira 客户端分别直连，资源、模板、Skill 和业务工具独立过滤', async (t) => {
  const { request, setup, issue, base, team, rpc, api, store, tool } = await lab(t)
  await setup()
  const supplier = await request('supplier', ['lookup_stock'])
  const internal = await request(
    'finance',
    ['lookup_stock', 'lookup_cost', 'handbook', 'stock_prompt', 'finance_skill', 'attachment'],
    { audience: 'internal' },
  )
  const external = issue(supplier.id),
    trusted = issue(internal.id)
  const c = new Client(
    { name: '独立应用', version: '1.0.0' },
    { capabilities: { extensions: { 'io.modelcontextprotocol/skills': {} } } },
  )
  await c.connect(
    new StreamableHTTPClientTransport(new URL(base + external.path), {
      requestInit: { headers: external.headers },
    }),
  )
  t.after(() => c.close())
  assert.deepEqual(
    (await c.listTools()).tools.map((t) => t.name),
    ['lookup_stock'],
  )
  assert.deepEqual((await c.listResources()).resources, [])
  const stock = await c.callTool({ name: 'lookup_stock', arguments: { code: 'A01' } })
  assert.deepEqual(stock.structuredContent, { code: 'A01', status: '已入库' })
  assert.ok((await tool(external, 'lookup_stock', { code: 'A02' })).error)
  assert.deepEqual((await rpc(external, 'prompts/list')).result.prompts, [])
  assert.deepEqual((await rpc(external, 'skills/list')).result.skills, [])
  const uri = (await rpc(trusted, 'skills/list')).result.skills[0].uri
  for (const target of [uri, 'mira://inventory/receipt/A01', 'mira://inventory/handbook']) {
    assert.ok((await rpc(external, 'resources/read', { uri: target })).error)
    assert.ok((await rpc(trusted, 'resources/read', { uri: target })).result.contents.length)
  }
  assert.ok((await rpc(trusted, 'prompts/get', { name: 'stock_prompt' })).result.messages.length)
  await assert.rejects(c.callTool({ name: 'adjust_price', arguments: {} }))
  const endpoint: Endpoint = {
    id: 'mcp-test',
    name: '受控库存',
    team,
    url: base + trusted.path,
    kind: 'mcp',
    description: '',
    key: trusted.headers.authorization.slice(7),
    keySet: true,
    at: 1,
    enabled: true,
  }
  const service = await discover(team, endpoint.id, endpoint)
  const cap = service.capabilities.find((item) => item.name === 'lookup_stock')!
  service.allowed = [cap.id]
  const hits = await fetchContext(
    team,
    service,
    [cap],
    { service: service.id, cap: cap.id, args: { code: 'A01' } },
    AbortSignal.timeout(5000),
    () => {},
    { endpoint },
  )
  assert.deepEqual(JSON.parse(hits[0].text), { code: 'A01', stock: 16, status: '已入库' })
  assert.equal(store.db.prepare('SELECT count(*) AS n FROM gatewayReceipts').get()?.n, 0)
  await api({ op: 'application', app: supplier.app, disabled: true })
  await assert.rejects(c.listTools())
  assert.ok((await tool(trusted)).result)
  await api({ op: 'application', app: supplier.app, disabled: false })
  await assert.rejects(c.request({ method: 'skills/list' }, ResultSchema))
})

test('SEC-01/02/11 网关与业务两段分离，个人委托、岗位、交付身份和同步用途不可冒用', async (t) => {
  const { store, team, setup, request, issue, tool, rpc, api } = await lab(t)
  await setup()
  const calls: Record<string, unknown>[] = []
  gatewayLab(store, { received: (e) => calls.push(e) })
  const personal = await request('personal', ['handbook'], { transport: 'gateway' })
  const progress = await request('post', ['lookup_cost'], { receiver: 'progress' })
  const conclusion = await request('post', ['lookup_cost'], { receiver: 'conclusion' })
  const own = await request('post', ['lookup_cost'])
  const sync = await request('sync', ['lookup_stock'])
  const token = issue(personal.id)
  const read = (headers: Record<string, string>) =>
    rpc({ ...token, headers }, 'resources/read', { uri: 'mira://inventory/handbook' })
  assert.equal((await read({})).status, 401)
  assert.equal((await read({ authorization: token.headers.authorization })).status, 401)
  assert.equal((await read({ authorization: token.headers['x-upstream-authorization'] })).status, 401)
  assert.equal(
    (
      await read({
        authorization: token.headers.authorization,
        'x-upstream-authorization': issue(own.id).headers.authorization,
      })
    ).status,
    401,
  )
  assert.equal((await read({ ...token.headers, cookie: 'mira_session=fixture' })).status, 403)
  assert.equal((await read({ ...token.headers, 'mcp-session-id': 'local' })).status, 403)
  assert.equal((await tool({ ...token, path: token.path.replace('inventory', 'finance') })).status, 401)
  assert.ok((await tool(token, 'lookup_cost')).error)
  assert.ok((await tool(issue(own.id), 'lookup_cost', { code: 'A01', employee: 'P01' })).error)
  assert.throws(() =>
    receiveGatewayErp(store, token.headers.authorization.slice(7), 'local-erp/east/' + team + '/inventory', {
      code: 'A01',
    }),
  )
  assert.equal(calls.length, 0)
  assert.ok((await read(token.headers)).result)
  assert.deepEqual(
    [calls[0].actor, calls[0].employee, calls[0].task, calls[0].purpose],
    ['W01', 'P01', personal.id, 'delegate'],
  )
  assert.deepEqual((await tool(issue(progress.id), 'lookup_cost')).result.structuredContent, {
    status: '已核对',
  })
  assert.deepEqual((await tool(issue(conclusion.id), 'lookup_cost')).result.structuredContent, {
    conclusion: '符合核价标准',
  })
  assert.equal((await tool(issue(own.id), 'lookup_cost')).result.structuredContent.cost, 3600)
  assert.equal(calls[3].actor, 'P01')
  await tool(issue(sync.id))
  assert.equal(calls[4].actor, sync.app)
  gatewayLab(store, { exchange: () => false, received: (e) => calls.push(e) })
  assert.equal((await tool(issue(sync.id))).error.data.kind, 'unavailable')
  await api({ op: 'identity', principal: 'post', paused: true })
  assert.ok((await read(token.headers)).error)
  assert.throws(() => issue(own.id))
  assert.equal(calls.length, 5)
})

function barrier() {
  let enter!: () => void, release!: () => void
  const entered = new Promise<void>((r) => (enter = r))
  const held = new Promise<void>((r) => (release = r))
  return {
    entered,
    wait: () => {
      enter()
      return held
    },
    release,
  }
}
test('SEC-05/13 并发、滑动窗口、应用和企业独立计量，超限未触达下游', async (t) => {
  const { store, api, setup, request, issue, tool, owner, publisher } = await lab(t)
  await setup()
  const a = await request('wang', ['lookup_stock']),
    b = await request('lin', ['lookup_stock'])
  const left = issue(a.id),
    right = issue(b.id)
  await api({ op: 'limit', scope: 'app', app: a.app, limit: { minute: 2, concurrent: 1, daily: 5 } })
  const gate = barrier()
  let count = 0
  gatewayLab(store, {
    received: () => count++,
    complete: async (e) => {
      if (e.app === a.app) await gate.wait()
    },
  })
  const first = tool(left)
  await gate.entered
  const concurrent = await tool(left)
  assert.equal(concurrent.status, 429)
  assert.match(concurrent.error.message, /并发/)
  assert.equal(count, 1)
  assert.equal((await tool(right)).result.structuredContent.stock, 29)
  gate.release()
  assert.ok((await first).result)
  assert.ok((await tool(left)).result)
  assert.equal((await tool(left)).status, 429)
  assert.equal(count, 3)
  store.db.prepare('UPDATE gatewayCalls SET at=at-61000 WHERE app=?').run(a.app)
  assert.ok((await tool(left)).result)
  await api({ op: 'limit', scope: 'enterprise', limit: { minute: 100, concurrent: 5, daily: 4 } })
  assert.match((await tool(left)).error.message, /企业/)
  assert.match((await tool(right)).error.message, /企业/)
  assert.equal(count, 4)
  const events = (await api({ op: 'list' })).events
  assert.equal(events.filter((e) => e.decision === '限流').length, 4)
  // The three-character SKU can occur inside a random 16-character ID.
  // Exclude only well-formed IDs in known metadata fields. Keep nested data,
  // decisions, summaries, error text and unexpected fields in the assertion.
  for (const event of events) {
    const data = { ...event }
    for (const key of ['id', 'team', 'app', 'call', 'grant', 'by'] as const) {
      if (/^[\w-]{16}$/.test(data[key] || '')) delete data[key]
    }
    // The configuration summary also lists the creator and reviewer IDs.
    if (event.action === '保存服务空间' && data.after)
      data.after = data.after.replaceAll(owner, '').replaceAll(publisher, '')
    assert.doesNotMatch(JSON.stringify(data), /A01/)
  }
  assert.equal(store.db.prepare('SELECT count(*) AS n FROM gatewayCalls').get()?.n, 4)
})

test('SEC-05 应用、成员和授权到期即时拦截在途回传，恢复不会复活旧票', async (t) => {
  const { store, team, api, setup, request, issue, tool, editor } = await lab(t)
  await setup()
  const a = await request('finance', ['lookup_cost']),
    b = await request('wang', ['lookup_stock'])
  const token = issue(a.id),
    other = issue(b.id)
  const gate = barrier()
  gatewayLab(store, {
    complete: async (e) => {
      if (e.app === a.app) await gate.wait()
    },
  })
  const result = tool(token, 'lookup_cost')
  await gate.entered
  await api({ op: 'batch', action: 'revoke', ids: [a.id] })
  gate.release()
  const late = await result
  assert.ok(late.error && !JSON.stringify(late).includes('3600'))
  assert.ok((await tool(other)).result)
  await setup({ enabled: false })
  await setup()
  assert.ok((await tool(other)).error)
  const original = Date.now
  const renewed = issueGatewayDemo(store, team, b.id, undefined, 1)
  try {
    const at = original()
    Date.now = () => at + 2000
    assert.equal((await tool(renewed)).status, 401)
    Date.now = () => at + day * 61
    assert.throws(() => issue(b.id))
    assert.equal((await api({ op: 'list' })).previews.find((p) => p.id === b.id)?.status, '已到期')
  } finally {
    Date.now = original
  }
  const fresh = issue(b.id)
  const workspace = store.space(editor, team).team
  workspace.members.find((m) => m.id === editor)!.access = 'changed-access'
  store.write(workspace)
  assert.ok((await tool(fresh)).error)
  assert.throws(() => issue(b.id))
})

test('SEC-16 独立迁移、写入双人审批、幂等回执、旧版下线和授权修订', async (t) => {
  const { store, team, api, setup, request, issue, tool, publisher, owner, editor, rpc } = await lab(t)
  await setup({ approvers: [publisher, editor] })
  const a = await request('finance', ['lookup_stock', 'lookup_cost'])
  const b = await request('wang', ['lookup_stock'])
  const oldA = issue(a.id),
    oldB = issue(b.id)
  const pub = await api({ op: 'publish', retire: Date.now() + day })
  assert.deepEqual(pub.space.versions[1].affected, [a.app, b.app])
  assert.equal(pub.events.filter((e) => e.action === '迁移通知').length, 2)
  await api({ op: 'migrate', id: a.id }, editor)
  assert.ok((await tool(oldA)).error)
  assert.ok((await tool(oldB)).result)
  assert.ok(
    (await tool(issue(a.id), 'adjust_price', { code: 'A01', price: 2900, operation: 'purchase-old' })).error,
  )
  const writing = await request('finance', ['adjust_price', 'receipt_status', 'lookup_stock'])
  const change = issue(writing.id)
  const submit = (price = 4200, operation = 'purchase-one') =>
    tool(change, 'adjust_price', { code: 'A01', price, operation })
  const before = () =>
    store.db.prepare("SELECT price FROM gatewayOrders WHERE team=? AND storeId='A' AND code='A01'").get(team)
      ?.price
  assert.equal(before(), 3600)
  assert.ok((await submit(10001)).error)
  const [first, repeated] = await Promise.all([submit(), submit()])
  const id = first.result.structuredContent.receipt
  assert.equal(repeated.result.structuredContent.receipt, id)
  assert.equal(before(), 3600)
  assert.ok((await submit(4300)).error)
  const decide = (user: string) => api({ op: 'decide', id, approve: true }, user)
  await assert.rejects(decide(editor), /自己/)
  await assert.rejects(decide(owner), /独立/)
  assert.equal((await api({ op: 'list' })).receipts[0].from, undefined)
  assert.equal((await api({ op: 'list' }, publisher)).receipts[0].from, 3600)
  await decide(publisher)
  await assert.rejects(decide(publisher), /已处理/)
  assert.equal(before(), 4200)
  assert.deepEqual(
    (await tool(change, 'receipt_status', { operation: 'purchase-one' })).result.structuredContent,
    { receipt: id, status: '已执行' },
  )
  assert.equal((await submit()).result.structuredContent.status, '已执行')
  const denied = await request('finance', ['receipt_status'])
  assert.ok((await tool(issue(denied.id), 'receipt_status', { receipt: id })).error)
  await api({ op: 'publish', retire: Date.now() + 10000 })
  await api({ op: 'migrate', id: a.id })
  const tools = await rpc(issue(a.id), 'tools/list')
  assert.deepEqual(
    tools.result.tools.map((k: { name: string }) => k.name),
    ['lookup_cost'],
  )
  const now = Date.now
  try {
    const at = now()
    Date.now = () => at + 20000
    assert.ok((await tool(change)).error)
    assert.equal(
      (await tool(change, 'receipt_status', { receipt: id })).result.structuredContent.status,
      '已执行',
    )
    await api({ op: 'batch', action: 'revoke', ids: [writing.id] })
    assert.ok((await tool(change, 'receipt_status', { receipt: id })).error)
    await api({ op: 'rollback', version: 1 })
    assert.throws(() => issue(writing.id))
    assert.ok((await tool(oldB)).result)
  } finally {
    Date.now = now
  }
})

test('受信适配 · 本机模拟身份、换票与独立 ERP 验证分段授权、最少字段、回传撤权和环境隔离', async (t) => {
  const { store, team, base, api, setup, request, issue, tool, rpc } = await lab(t)
  await setup()
  const demo = issue((await request('wang', ['lookup_stock'])).id)
  const issuer = 'https://identity.example.test'
  const endpoint = 'https://erp.example.test/inventory'
  const origin = base.replace('http:', 'https:')
  const binding = {
    id: 'buyer-grant',
    client: 'warehouse-app',
    label: '测试采购岗',
    origin: 'test-tenant',
    audience: 'named',
    transport: 'gateway',
    purpose: 'position',
    employee: 'BOT01',
    task: 'fixture-job',
    subject: 'BOT01',
    site: 'NORTH',
    recipient: 'receiver01',
    receiver: 'progress',
    service: 'inventory',
    caps: ['lookup_cost'],
  }
  const cfg = {
    team,
    tenant: 'test-tenant',
    origin,
    issuer,
    introspect: issuer + '/verify',
    exchange: issuer + '/exchange',
    secretEnv: 'MIRA_GATEWAY_SECRET_TEST',
    targets: { inventory: endpoint },
    bindings: [binding],
  }
  process.env.MIRA_GATEWAY_MODE = 'trusted'
  process.env.MIRA_GATEWAY_TRUST = JSON.stringify([cfg])
  process.env.MIRA_GATEWAY_SECRET_TEST = 'fixture-service-only'
  const fresh = await api({ op: 'list' })
  assert.equal(fresh.space.apps.length, 0)
  assert.equal(fresh.events.length, 0)
  assert.equal(fresh.space.enabled, false)
  assert.equal((await tool(demo)).status, 403)
  await setup()
  const grant = await request('verified', ['lookup_cost'], { binding: binding.id })
  const unverified = (await api({ op: 'list' })).previews[0]
  assert.deepEqual(unverified.ceiling, {
    listed: ['lookup_cost'],
    approved: ['lookup_cost'],
    range: '仅办理状态',
  })
  assert.deepEqual(unverified.approved, [])
  assert.deepEqual(unverified.listed, [])
  assert.match(unverified.range, /待企业客户端核验/)
  assert.throws(() => issue(grant.id))
  assert.deepEqual((await api({ op: 'list', subject: 'BOT01' })).matched, [grant.id])
  assert.deepEqual((await api({ op: 'list', subject: 'unknown-person' })).matched, [])
  await assert.rejects(api({ op: 'probe', id: grant.id }))
  const claims = {
    epoch: 1,
    revision: grant.revision,
    team,
    tenant: cfg.tenant,
    client: binding.client,
    binding: binding.id,
    origin: binding.origin,
    subject: binding.subject,
    site: binding.site,
    recipient: binding.recipient,
    purpose: binding.purpose,
    task: binding.task,
    employee: binding.employee,
  }
  const gateway = 'fixture-application-ticket',
    credential = 'fixture-subject-ticket',
    downstream = 'fixture-downstream-ticket'
  const headers = { authorization: 'Bearer ' + gateway, 'x-upstream-authorization': 'Bearer ' + credential }
  const client = { headers, path: demo.path }
  let mode = 'ok',
    checks = 0,
    exchanges = 0,
    received = 0,
    revoked = false
  const exp = Math.floor(Date.now() / 1000) + 100
  const records: { path: string; auth?: string; body: Record<string, unknown> }[] = []
  const peer = createServer(async (req, res) => {
    let raw = ''
    for await (const chunk of req) raw += chunk
    const body = JSON.parse(raw)
    const path = req.url!
    records.push({ path, auth: req.headers.authorization, body })
    const answer = (data: object) => {
      res.setHeader('Content-Type', 'application/json')
      res.end(JSON.stringify(data))
    }
    if (path === '/inventory') {
      received++
      if (mode === 'revoke') revoked = true
      return answer({
        active: true,
        ...claims,
        ...body,
        site: mode === 'wrongSite' ? 'OTHER' : binding.site,
        result: { code: 'A01', status: '已核对', cost: 987654, source: 'private-document' },
      })
    }
    if (
      req.headers.authorization !== 'Bearer fixture-service-only' ||
      body.token !== credential ||
      body.gateway !== gateway
    )
      return answer({ active: false })
    if (path === '/verify') {
      checks++
      return answer({
        ...claims,
        active: !revoked,
        issuer,
        exp: mode === 'expired' ? 1 : exp,
        audience: mode === 'badAudience' ? endpoint : origin + client.path,
        grant: grant.id,
        gatewayVerified: mode !== 'noGateway',
        scope: mode === 'noScope' ? [] : ['lookup_cost'],
        employee: mode === 'missingEmployee' ? undefined : binding.employee,
        tenant: mode === 'wrongTenant' ? 'another' : cfg.tenant,
      })
    }
    exchanges++
    if (mode === 'redirect') {
      res.writeHead(302, { location: endpoint })
      res.end()
      return
    }
    const { call, action, requestHash } = body
    return answer({
      ...claims,
      active: mode !== 'failed',
      issuer,
      exp: exp - 10,
      call,
      action,
      requestHash,
      grant: grant.id,
      audience: mode === 'badTarget' ? issuer : endpoint,
      scope: [action],
      access_token: mode === 'reuse' ? credential : downstream,
    })
  })
  peer.listen(0, '127.0.0.1')
  await once(peer, 'listening')
  const local = 'http://127.0.0.1:' + (peer.address() as AddressInfo).port
  const original = globalThis.fetch
  globalThis.fetch = async (url, init) => {
    if (String(url).startsWith(base + '/')) return original(url, init)
    assert.ok([cfg.introspect, cfg.exchange, endpoint].includes(String(url)))
    return original(local + new URL(String(url)).pathname, init)
  }
  t.after(async () => {
    globalThis.fetch = original
    await new Promise<void>((resolve) => peer.close(() => resolve()))
  })
  assert.ok((await rpc(client, 'tools/list')).result.tools.length)
  const out = await tool(client, 'lookup_cost')
  assert.deepEqual(out.result.structuredContent, { status: '已核对' })
  assert.equal(checks, 3)
  assert.equal(exchanges, 1)
  assert.equal(received, 1)
  const checked = await api({ op: 'list' })
  assert.equal(checked.space.grants[0].verifiedUntil, exp * 1000)
  assert.deepEqual(checked.previews[0].approved, ['lookup_cost'])
  assert.equal(checked.previews[0].range, '仅办理状态')
  const clock = Date.now
  try {
    Date.now = () => exp * 1000
    const expired = (await api({ op: 'list' })).previews[0]
    assert.deepEqual(expired.ceiling, unverified.ceiling)
    assert.deepEqual(expired.approved, [])
    assert.deepEqual(expired.listed, [])
    assert.match(expired.range, /过期/)
  } finally {
    Date.now = clock
  }
  assert.ok(!JSON.stringify(out).includes('987654'))
  const backend = records.find((r) => r.path === '/inventory')!
  assert.equal(backend.auth, 'Bearer ' + downstream)
  assert.equal(backend.body.call, out.call)
  assert.ok(!JSON.stringify(backend.body).includes('ticket'))
  assert.ok((await tool(demo)).error)
  for (mode of [
    'wrongTenant',
    'badAudience',
    'expired',
    'missingEmployee',
    'noGateway',
    'noScope',
    'badTarget',
    'failed',
    'redirect',
    'reuse',
  ]) {
    assert.ok((await tool(client, 'lookup_cost')).error, mode)
    assert.equal(received, 1, mode)
    if (mode === 'noScope') assert.deepEqual((await api({ op: 'list' })).previews[0].approved, [])
  }
  mode = 'noScope'
  assert.deepEqual((await rpc(client, 'tools/list')).result.tools, [])
  const narrowed = (await api({ op: 'list' })).previews[0]
  assert.deepEqual(narrowed.approved, [])
  assert.deepEqual(narrowed.ceiling, unverified.ceiling)
  assert.ok(narrowed.flags.includes('超出职责'))
  assert.equal(narrowed.range, '未获数据使用权')
  mode = 'wrongSite'
  assert.ok((await tool(client, 'lookup_cost')).error)
  mode = 'revoke'
  assert.ok((await tool(client, 'lookup_cost')).error)
  const report = JSON.stringify(await api({ op: 'list' }))
  for (const secret of [
    gateway,
    credential,
    downstream,
    'fixture-service-only',
    '987654',
    'private-document',
    'fixture-job',
    'BOT01',
  ])
    assert.equal(report.includes(secret), false)
  mode = 'ok'
  revoked = false
  await setup({ enabled: false })
  const disabledSize = records.length
  assert.equal((await tool(client, 'lookup_cost')).status, 403)
  assert.equal(records.length, disabledSize)
  const reopened = await setup()
  assert.equal(reopened.space.grants[0].verified, undefined)
  assert.equal(reopened.space.grants[0].verifiedUntil, undefined)
  assert.match(reopened.previews[0].range, /待企业客户端核验/)
  assert.ok((await tool(client, 'lookup_cost')).error)
  assert.equal(received, 3)
  const size = records.length
  delete process.env.MIRA_GATEWAY_SECRET_TEST
  assert.equal((await tool(client, 'lookup_cost')).status, 503)
  process.env.MIRA_GATEWAY_MODE = 'off'
  assert.equal((await tool(demo)).status, 404)
  assert.equal(records.length, size)
  process.env.MIRA_GATEWAY_MODE = 'demo'
  assert.equal((await api({ op: 'list' })).space.apps.length, 1)
  assert.equal((await tool(demo)).result.structuredContent.stock, 16)
  assert.equal(store.db.prepare('SELECT count(*) AS n FROM gatewayOrders').get()?.n, 3)
})

test('SEC-01/09/13 同号商品的企业与团队隔离，企业限额跨团队共享，其他企业仍正常', async (t) => {
  const { store, owner, team, setup, request, issue, tool, api, join } = await lab(t)
  await setup()
  const a = await request('wang', ['lookup_stock'])
  async function another(enterprise: string) {
    const space = String(store.execute(owner, { op: 'team.create', name: '测试团队' })),
      person = join('editor', space)
    const action = (op: Action, user = owner) => gatewayApi(store, user, { ...op, team: space })
    await action({ op: 'configure', owner, enterprise, department: '运营', enabled: true })
    const g = (
      await action(
        {
          op: 'apply',
          name: '应用1',
          principal: 'wang',
          service: 'inventory',
          receiver: 'self',
          audience: 'named',
          transport: 'direct',
          expires: Date.now() + day,
          requested: ['lookup_stock'],
        },
        person,
      )
    ).space.grants[0]
    await action({ op: 'review', approve: true, id: g.id, approved: g.requested })
    return { token: issueGatewayDemo(store, space, g.id), space, person }
  }
  const b = await another('east'),
    west = await another('west')
  store.db
    .prepare("UPDATE gatewayOrders SET stock=33 WHERE team=? AND storeId='A' AND code='A01'")
    .run(b.space)
  await api({ op: 'limit', scope: 'enterprise', limit: { minute: 2, concurrent: 4, daily: 40 } })
  const left = issue(a.id)
  assert.ok((await tool({ ...left, path: b.token.path })).error)
  assert.ok((await tool({ ...b.token, path: west.token.path })).error)
  await assert.rejects(api({ op: 'list' }, west.person))
  assert.throws(() => issueGatewayDemo(store, team, west.space))
  assert.equal((await tool(left)).result.structuredContent.stock, 16)
  assert.equal((await tool(b.token)).result.structuredContent.stock, 33)
  assert.equal((await tool(b.token)).status, 429)
  assert.equal((await tool(left)).status, 429)
  assert.equal((await tool(west.token)).result.structuredContent.stock, 66)
  const view = await api({ op: 'list' })
  assert.equal(view.usage.apps[a.app].recent, 1)
  assert.equal(view.usage.enterprise?.recent, 2)
  assert.equal(view.usage.services.inventory?.recent, 1)
  assert.ok(!JSON.stringify(view).includes(west.space))
})

test('SEC-07/16 未决续期不能越过撤权，版本回切不能复活依赖旧定义的操作', async (t) => {
  const { owner, setup, request, apply, approve, api, issue, tool } = await lab(t)
  await assert.rejects(setup({ approvers: [owner] }), /不能为自己/)
  await setup()
  const old = await request('finance', ['lookup_stock'])
  const pending = await apply('finance', ['lookup_stock', 'lookup_cost'], { replaces: old.id })
  await api({ op: 'batch', action: 'revoke', ids: [old.id] })
  await assert.rejects(approve(pending.id, pending.requested), /失效/)
  const next = await request('finance', ['lookup_stock', 'lookup_cost'])
  await api({ op: 'publish', retire: Date.now() + day })
  await api({ op: 'publish', retire: Date.now() + day })
  await api({ op: 'migrate', id: next.id })
  assert.ok((await tool(issue(next.id), 'lookup_stock', { sku: 'A01' })).error)
  assert.ok((await tool(issue(next.id), 'lookup_cost')).result)
  await api({ op: 'rollback', version: 1 })
  await api({ op: 'migrate', id: next.id })
  assert.ok((await tool(issue(next.id))).error)
  assert.ok((await tool(issue(next.id), 'lookup_cost')).result)
  assert.throws(() => issue(old.id))
  const now = Date.now
  try {
    const at = now()
    Date.now = () => at + day * 32
    const state = await api({ op: 'list' })
    assert.equal(state.space.current, 3)
    assert.ok(state.previews.find((p) => p.id === next.id)?.flags.includes('闲置超过 30 天'))
  } finally {
    Date.now = now
  }
})

test('SEC-07/09 HTTP 正式路由与 SQLite 重开，批准范围与调用证据持久化，短期凭证不落库', async (t) => {
  const original = process.env
  process.env = { PATH: original.PATH }
  t.after(() => {
    process.env = original
  })
  const { application } = await import('../../../src/bootstrap/http.ts')
  const { join } = await import('node:path')
  const { tmpdir } = await import('node:os')
  const { mkdtempSync, readdirSync, rmSync, readFileSync } = await import('node:fs')
  const dir = mkdtempSync(join(tmpdir(), 'mira-gateway-test-'))
  t.diagnostic('本次临时联测目录 ' + dir)
  const path = join(dir, 'gateway.sqlite')
  const db = new Store(path, () => [])
  const server = await application(db)
  let closed = false
  async function close() {
    await server.dispose()
    db.db.close()
    closed = true
  }
  t.after(async () => {
    if (!closed) await close()
    assert.ok(readdirSync(dir).every((filename) => /^gateway\.sqlite(-wal|-shm)?$/.test(filename)))
    rmSync(dir, { recursive: true })
  })
  server.listen(0, '127.0.0.1')
  await once(server, 'listening')
  const base = 'http://127.0.0.1:' + (server.address() as AddressInfo).port
  const owner = db.onboard(),
    editor = db.onboard()
  const team = db.profile(owner.user).teams[0].id
  db.execute(editor.user, {
    op: 'team.join',
    code: db.execute(owner.user, { op: 'invite', team, role: 'editor' }),
  })
  const http = (body: Action, token = owner.token) =>
    fetch(base + '/api/gateway', {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        Origin: base,
        Cookie: 'mira_session=' + token,
      },
      body: JSON.stringify({ ...body, team }),
    })
  assert.equal((await http({ op: 'list' }, 'missing')).status, 401)
  assert.equal(
    (
      await http({
        op: 'configure',
        owner: owner.user,
        enabled: true,
        enterprise: 'east',
        department: '模拟业务',
      })
    ).status,
    200,
  )
  const args = {
    op: 'apply',
    name: '模拟客户端',
    receiver: 'self',
    service: 'inventory',
    principal: 'finance',
    transport: 'direct',
    audience: 'internal',
    requested: ['lookup_cost'],
    expires: Date.now() + day,
  }
  const grant = (await (await http(args, editor.token)).json()).space.grants[0]
  assert.equal(
    (await http({ op: 'review', id: grant.id, approve: true, approved: grant.requested })).status,
    200,
  )
  const credential = issueGatewayDemo(db, team, grant.id)
  const httpTool = async (headers: Record<string, string>) =>
    fetch(base + credential.path, {
      method: 'POST',
      headers: { ...headers, 'Content-Type': 'application/json' },
      body: JSON.stringify({
        jsonrpc: '2.0',
        id: 1,
        method: 'tools/call',
        params: { name: 'lookup_cost', arguments: { code: 'A01' } },
      }),
    })
  assert.equal((await httpTool({ authorization: 'Bearer ' + owner.token })).status, 401)
  assert.equal((await httpTool({ cookie: 'mira_session=' + owner.token })).status, 403)
  const result = await httpTool(credential.headers)
  assert.equal((await result.json()).result.structuredContent.cost, 3600)
  const trace = result.headers.get('x-mira-call')
  await close()
  assert.equal(readFileSync(path).includes(credential.headers.authorization.slice(7)), false)
  const restored = new Store(path, () => [])
  try {
    const state = await gatewayApi(restored, owner.user, { op: 'list', team, call: trace })
    assert.equal(state.previews[0].status, '生效中')
    assert.ok(state.events.some((e) => e.call === trace && e.decision === '允许'))
    assert.equal(state.usage.enterprise?.total, 1)
    assert.notEqual(
      issueGatewayDemo(restored, team, grant.id).headers.authorization,
      credential.headers.authorization,
    )
  } finally {
    restored.db.close()
  }
})

test('本机管理页联测复用服务端校验，只返回获批字段名和回执编号，调价审批后可核对', async (t) => {
  const { api, setup, request, editor, publisher, store, team } = await lab(t)
  await setup()
  await api({ op: 'publish', retire: Date.now() + day })
  const grant = await request('finance', ['lookup_cost', 'adjust_price', 'receipt_status'])
  const check = { op: 'trial', id: grant.id, name: 'lookup_cost', args: { code: 'A01' } }
  await assert.rejects(api(check), /仅应用负责人/)
  const result = await api(check, editor)
  assert.deepEqual(result.trial?.fields, ['商品编号', '核对结论', '成本'])
  assert.ok(!JSON.stringify(result.trial).includes('3600'))
  assert.ok(!JSON.stringify(result).includes('mira_demo_'))
  await assert.rejects(api({ ...check, name: 'lookup_stock' }, editor), /授权范围/)
  const action = {
    ...check,
    name: 'adjust_price',
    args: { code: 'A01', price: 4200, operation: 'ui-001-request' },
  }
  const applied = await api(action, editor)
  const receipt = applied.trial!.receipt
  assert.ok(receipt)
  assert.equal(applied.receipts[0].from, undefined)
  assert.equal((await api(action, editor)).trial?.receipt, receipt)
  await api({ op: 'decide', id: receipt, approve: true }, publisher)
  assert.equal(
    (await api({ ...check, name: 'receipt_status', args: { receipt } }, editor)).receipts[0].status,
    'approved',
  )
  assert.equal(
    store.db.prepare("SELECT price FROM gatewayOrders WHERE team=? AND storeId='A' AND code='A01'").get(team)
      ?.price,
    4200,
  )
})

test('问题 10 · 参数错误、业务拒绝和服务不可用分开处理，受理断线只按原编号查证', async (t) => {
  const { store, setup, api, request, issue, tool } = await lab(t)
  await setup()
  await api({ op: 'publish', retire: Date.now() + day })
  const g = await request('finance', ['adjust_price', 'receipt_status'])
  const ticket = issue(g.id)
  const base = { operation: 'stable-operation-id', code: 'A01', price: 4000 }
  const submit = (args: object) => tool(ticket, 'adjust_price', args)
  assert.equal((await submit({ price: 3000 })).error.data.kind, 'invalid')
  assert.equal((await submit({ ...base, code: 'A99' })).error.data.kind, 'denied')
  gatewayLab(store, { exchange: () => false })
  assert.equal((await submit(base)).error.data.kind, 'unavailable')
  assert.equal(store.db.prepare('SELECT count(*) AS n FROM gatewayReceipts').get()?.n, 0)
  const clear = gatewayLab(store, {
    complete: async () => {
      throw Error('private-diagnostic')
    },
  })
  const unknown = await submit(base)
  clear()
  assert.equal(unknown.error.code, -32004)
  assert.equal(unknown.error.data.kind, 'unknown')
  assert.ok(!JSON.stringify(unknown).includes('private-diagnostic'))
  const evidence = await tool(ticket, 'receipt_status', { operation: base.operation })
  assert.equal(evidence.result.structuredContent.status, '待审批')
  assert.equal(
    (await submit(base)).result.structuredContent.receipt,
    evidence.result.structuredContent.receipt,
  )
  assert.equal(store.db.prepare('SELECT count(*) AS n FROM gatewayReceipts').get()?.n, 1)
  const events = (await api({ op: 'list', call: unknown.call })).events
  assert.equal(events.filter((e) => e.decision === '待核对').length, 1)
  assert.ok(!JSON.stringify(events).includes('private-diagnostic'))
})

test('SEC-09/13 同一财务身份跨应用、同一应用跨身份、服务额度与原样刷新互相独立', async (t) => {
  const { setup, api, request, issue, tool, store, apply } = await lab(t)
  await setup()
  let received = 0
  gatewayLab(store, { received: () => received++ })
  const stock = await request('finance', ['lookup_stock'])
  const finance = await request('finance', ['lookup_cost'])
  const other = await request('wang', ['lookup_stock'], { app: finance.app })
  const costs = issue(finance.id)
  const resource = await request('finance', ['lookup_cost'], { app: finance.app, service: 'finance' })
  const second = issue(resource.id)
  await setup()
  await setup()
  await assert.rejects(apply('wang', ['lookup_cost']), /超出/)
  assert.ok((await tool(issue(stock.id), 'lookup_cost')).error)
  assert.ok((await tool(issue(other.id), 'lookup_cost')).error)
  assert.ok((await tool({ ...costs, path: second.path }, 'lookup_cost')).error)
  assert.equal(received, 0)
  await api({
    op: 'limit',
    scope: 'service',
    service: 'inventory',
    limit: { minute: 1, concurrent: 3, daily: 5 },
  })
  assert.equal((await tool(costs, 'lookup_cost')).result.structuredContent.cost, 3600)
  assert.match((await tool(issue(stock.id))).error.message, /服务/)
  assert.equal((await tool(second, 'lookup_cost')).result.structuredContent.cost, 3600)
  assert.equal(received, 2)
  const report = await api({ op: 'list' })
  assert.equal(report.usage.services.inventory?.recent, 1)
  assert.equal(report.usage.services.finance?.recent, 1)
  assert.equal(report.usage.apps[finance.app].total, 2)
})

test('受信直连 · 按已核验的委托人、工号、事项、接收人取交集，换票途中撤权不触达业务系统', async (t) => {
  const { team, base, setup, request, api, tool } = await lab(t)
  const origin = base.replace('http:', 'https:'),
    issuer = 'https://authority.example.test'
  const target = 'https://business.example.test/stock'
  const policy = {
    id: 'delegated',
    client: 'stock-portal',
    label: '受托查询',
    origin: 'supplier-east',
    audience: 'named',
    transport: 'direct',
    service: 'inventory',
    purpose: 'delegate',
    subject: 'worker-id',
    employee: 'digital-id',
    task: 'internal-case-id',
    site: 'site-id',
    recipient: 'worker-id',
    receiver: 'self',
    caps: ['lookup_stock'],
  }
  const config = {
    team,
    tenant: policy.origin,
    origin,
    issuer,
    introspect: issuer + '/introspect',
    exchange: issuer + '/authorize',
    secretEnv: 'MIRA_GATEWAY_SECRET_DIRECT',
    targets: { inventory: target },
    bindings: [policy],
  }
  process.env.MIRA_GATEWAY_MODE = 'trusted'
  process.env.MIRA_GATEWAY_TRUST = JSON.stringify([config])
  process.env.MIRA_GATEWAY_SECRET_DIRECT = 'private-synthetic-issuer-key'
  await setup()
  const g = await request('verified', ['lookup_stock'], { binding: policy.id })
  const path = '/api/mcp/' + team + '/inventory/v1'
  const token = 'entry-credential-fixture',
    downstream = 'short-erp-credential-fixture'
  const client = { path, headers: { authorization: 'Bearer ' + token } }
  const claims = {
    active: true,
    tenant: policy.origin,
    team,
    origin: policy.origin,
    binding: policy.id,
    client: policy.client,
    subject: policy.subject,
    employee: policy.employee,
    site: policy.site,
    task: policy.task,
    recipient: policy.recipient,
    purpose: policy.purpose,
    grant: g.id,
    epoch: 1,
    revision: g.revision,
  }
  const original = globalThis.fetch,
    gate = barrier()
  let stage = 'ok',
    accepted = 0,
    changed = ''
  const exp = Math.floor(Date.now() / 1000) + 100
  globalThis.fetch = async (url, init) => {
    if (String(url).startsWith(base + '/')) return original(url, init)
    const body = JSON.parse(String(init?.body))
    const authorization = new Headers(init?.headers).get('authorization')
    if (url === target) {
      accepted++
      assert.equal(authorization, 'Bearer ' + downstream)
      assert.deepEqual(body.arguments, { code: 'A01' })
      for (const privateValue of [token, policy.employee, policy.task, policy.subject])
        assert.ok(!JSON.stringify(body).includes(privateValue))
      return Response.json({
        ...claims,
        ...body,
        result: { code: 'A01', status: '已入库', stock: 24, cost: 9999 },
      })
    }
    assert.equal(authorization, 'Bearer private-synthetic-issuer-key')
    if (url === config.introspect)
      return Response.json({
        ...claims,
        issuer,
        exp,
        scope: policy.caps,
        audience: origin + path,
        ...(changed ? { [changed]: 'invalid' } : {}),
      })
    assert.equal(url, config.exchange)
    assert.equal(body.token, token)
    if (stage === 'hold') await gate.wait()
    return Response.json({
      ...claims,
      issuer,
      exp: exp - 10,
      scope: policy.caps,
      audience: target,
      access_token: downstream,
      call: body.call,
      requestHash: body.requestHash,
      action: body.action,
    })
  }
  t.after(() => {
    globalThis.fetch = original
  })
  assert.deepEqual((await tool(client)).result.structuredContent, {
    code: 'A01',
    stock: 24,
    status: '已入库',
  })
  assert.equal((await api({ op: 'list' })).previews[0].range, '商品编号、库存与状态')
  for (changed of [
    'issuer',
    'client',
    'subject',
    'employee',
    'site',
    'task',
    'recipient',
    'purpose',
    'epoch',
    'revision',
  ]) {
    assert.ok((await tool(client)).error, changed)
  }
  changed = ''
  assert.equal(accepted, 1)
  assert.deepEqual((await api({ op: 'list', subject: policy.employee })).matched, [g.id])
  assert.deepEqual((await api({ op: 'list', subject: policy.subject })).matched, [g.id])
  stage = 'hold'
  const late = tool(client)
  await gate.entered
  await api({ op: 'batch', action: 'revoke', ids: [g.id] })
  gate.release()
  assert.ok((await late).error)
  assert.equal(accepted, 1)
  process.env.MIRA_GATEWAY_TRUST = JSON.stringify([
    { ...config, targets: { inventory: 'http://business.example.test/stock' } },
  ])
  assert.equal((await tool(client)).status, 503)
  process.env.MIRA_GATEWAY_TRUST = JSON.stringify([
    { ...config, targets: { inventory: 'https://replacement.example.test/stock' } },
  ])
  assert.equal((await api({ op: 'list' })).space.enabled, false)
  assert.equal(accepted, 1)
})
