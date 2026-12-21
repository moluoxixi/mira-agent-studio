import { test, type TestContext } from 'node:test'
import assert from 'node:assert/strict'
import { once } from 'node:events'
import { request } from 'node:http'
import type { AddressInfo } from 'node:net'
import { Client } from '@modelcontextprotocol/sdk/client/index.js'
import { StreamableHTTPClientTransport } from '@modelcontextprotocol/sdk/client/streamableHttp.js'
import { fixture, denied } from '../../helpers/workspace.ts'
import { saveBusinessSettings } from '../../../src/modules/operations/public.ts'
import { manageAccess } from '../../../src/modules/gateway/server-access.ts'
import { publishedMessage, publishedRoute } from '../../../src/modules/gateway/server-protocol.ts'
import { application } from '../../../src/bootstrap/http.ts'
import { serverPath } from '@mira/domain/mcp-servers'
import { blankSpec, newField } from '@mira/domain/tool-spec'
import type { Action } from '@mira/domain/types'

const origin = 'https://mira.example.test',
  url = 'https://erp.example.test/count',
  issuer = 'https://issuer.example.test'
const tool = 'count_goods',
  client = 'shop-app',
  target = 'supply'
const upstream = 'integration-app-fixture',
  downstream = 'integration-bound-fixture'
function setup(t: TestContext) {
  const original = process.env,
    fetcher = globalThis.fetch
  t.after(() => {
    process.env = original
    globalThis.fetch = fetcher
  })
  process.env = {
    PATH: original.PATH,
    MIRA_BROKER_URL: issuer + '/issue',
    MIRA_BROKER_KEY: 'test-only',
    MIRA_BROKER_ROUTES: JSON.stringify({ [target]: url }),
  }
  const { db, team, user, act, invite } = fixture(t)
  const publisher = invite('publisher'),
    editor = invite('editor'),
    member = invite('member')
  const source = act({ op: 'connector.save', kind: 'business', method: 'GET', url, name: '库存只读', target })
  const spec = {
    ...blankSpec(),
    name: tool,
    description: '查询库存余量',
    method: 'GET',
    path: '/count',
    evidence: '库存查询规范',
    errors: '未找到时提示',
    inputs: [{ ...newField(), name: 'sku', field: 'number', required: true }],
    outputs: [{ ...newField(), name: 'remaining', field: 'data.available', type: 'integer', required: true }],
  }
  const id = act({
    op: 'service.define',
    spec,
    source,
    sourceAt: db.registry.get(team, source)!.at,
    confirmed: true,
  })
  const service = () => db.space(user, team).team.services.find((s) => s.id === id)!
  const cap = service().capabilities[0]
  const authorize = (enabled: boolean) =>
    act({
      op: 'service.update',
      id,
      at: service().at,
      enabled,
      allowed: enabled ? [cap.id] : [],
      approval: true,
    })
  authorize(true)
  const creation = {
    op: 'service.compose',
    name: '零售只读',
    description: '查询门店库存',
    tools: [{ service: id, cap: cap.id, definition: cap.definition }],
  }
  const server = act(creation)
  const entry = () => db.space(user, team).team.mcpServers!.find((s) => s.id === server)!
  const path = serverPath(team, entry())
  const api = (x: Action, as = user) => manageAccess(db, as, { team, server, ...x })
  const input = {
    op: 'request',
    version: 1,
    client,
    tools: [tool],
    days: 1,
    limit: 2,
    reason: '只读库存核对',
  }
  const directory = {
    team,
    tenant: 'retail',
    origin,
    issuer,
    introspect: issuer + '/claims',
    exchange: issuer + '/exchange',
    secretEnv: 'MIRA_MCP_ISSUER_KEY_TEST',
    bindings: [
      {
        id: client,
        name: '门店报表',
        client: 'client1',
        subject: 'clerk',
        identity: '门店专员',
        recipient: '门店组',
        purpose: '核对库存',
        tools: [{ name: tool, url, target }],
      },
    ],
  }
  const install = () => {
    Object.assign(process.env, {
      NODE_ENV: 'production',
      MIRA_ORIGIN: origin,
      MIRA_MCP_ISSUER_KEY_TEST: 'local-integration-test',
      MIRA_MCP_APPLICATIONS: JSON.stringify([directory]),
    })
  }
  let grant = ''
  function approve() {
    const pending = api(input).grants[0]
    grant = pending.id
    return api({ op: 'approve', id: grant, at: pending.at }, publisher)
  }
  const events: string[] = []
  let enterprise = () => {}
  const claims = {
    active: true,
    team,
    issuer,
    tenant: 'retail',
    binding: client,
    client: 'client1',
    subject: 'clerk',
    recipient: '门店组',
    purpose: '核对库存',
    scope: [tool],
  }
  const now = Math.floor(Date.now() / 1000)
  const remote = async (req: Request) => {
    if (req.url === directory.introspect) {
      const data = await req.json()
      assert.equal(data.audience, origin + path)
      assert.equal(data.token, upstream)
      return Response.json({ ...claims, audience: data.audience, grant, exp: now + 150 })
    }
    if (req.url === directory.exchange) {
      const { token, from, ...data } = await req.json()
      assert.equal(token, upstream)
      assert.equal(from, origin + path)
      assert.equal(data.audience, target)
      assert.equal(data.action, tool)
      assert.equal(data.resource, url)
      assert.ok(data.requestHash)
      events.push('exchange')
      return Response.json({ ...claims, ...data, exp: now + 60, access_token: downstream })
    }
    assert.equal(req.url, url + '?number=A01')
    assert.equal(req.headers.get('Authorization'), 'Bearer ' + downstream)
    assert.equal(req.method, 'GET')
    events.push('query')
    enterprise()
    return Response.json({ data: { available: 27, unapproved: '不应出现在返回结果' } })
  }
  globalThis.fetch = (u, init) => remote(new Request(u, init))
  const run = (method = 'tools/call', params: unknown = { name: tool, arguments: { sku: 'A01' } }) =>
    publishedMessage(
      db,
      path,
      { authorization: 'Bearer ' + upstream },
      { id: 1, jsonrpc: '2.0', method, params },
      new AbortController().signal,
    )
  return {
    db,
    team,
    user,
    editor,
    publisher,
    member,
    api,
    install,
    input,
    approve,
    authorize,
    entry,
    path,
    events,
    remote,
    act,
    creation,
    claims,
    run,
    onQuery: (callback: () => void) => (enterprise = callback),
  }
}

test('网关默认关闭，部署范围、跨角色审批、授权限额及来源变化在每次调用前生效', async (t) => {
  const { api, install, input, approve, editor, publisher, member, path, authorize, events, run } = setup(t)
  assert.equal(publishedRoute(path), undefined)
  assert.equal(api({ op: 'list' }).clients.length, 0)
  install()
  assert.throws(() => api(input, member), denied)
  assert.throws(() => api({ ...input, tools: ['unapproved'] }), denied)
  const one = api(input, editor).grants[0]
  assert.throws(() => api({ op: 'approve', id: one.id, at: one.at }, editor), denied)
  assert.throws(() => api({ op: 'approve', id: one.id, at: one.at }, publisher), denied)
  api({ op: 'reject', id: one.id, at: one.at })
  const page = approve()
  assert.equal(page.address, origin + path)
  assert.equal(page.grants[0].status, 'approved')
  assert.throws(() => api(input), /已有/)
  assert.equal(JSON.stringify(page).includes(process.env.MIRA_MCP_ISSUER_KEY_TEST!), false)
  assert.match(JSON.stringify(await run('tools/call', { name: tool, arguments: { extra: 1 } })), /-32602/)
  assert.equal(events.length, 0)
  assert.match(JSON.stringify(await run()), /remaining.*27/)
  await run()
  await assert.rejects(run(), /限额/)
  assert.deepEqual(events, ['exchange', 'query', 'exchange', 'query'])
  authorize(false)
  authorize(true)
  assert.equal(api({ op: 'list' }).grants[0].status, 'stale')
  await assert.rejects(run(), denied)
})
test('返回过程中撤销授权会丢弃结果，服务改版不会自动承接旧应用权限', async (t) => {
  const { api, approve, install, run, events, onQuery, act, creation, entry, db, team } = setup(t)
  install()
  const permission = approve().grants[0]
  onQuery(() => api({ op: 'revoke', id: permission.id, at: permission.at }))
  await assert.rejects(run(), denied)
  assert.deepEqual(events, ['exchange', 'query'])
  assert.equal(api({ op: 'list' }).grants[0].status, 'revoked')
  approve()
  act({ ...creation, id: entry().id, at: entry().at, description: '修改说明' })
  await assert.rejects(run(), denied)
  assert.equal(api({ op: 'list' }).address, undefined)
  assert.equal(api({ op: 'list' }).grants[0].status, 'stale')
  const audit = JSON.stringify(db.db.prepare('SELECT body FROM audit WHERE team=?').all(team))
  for (const value of [upstream, downstream, 'A01', 'unapproved']) assert.ok(!audit.includes(value))
})
test('紧急停用再恢复仍须重新审批，取消部署连接后不可访问，旧授权仍可永久收回', async (t) => {
  const { db, user, team, api, run, install, approve, events } = setup(t)
  assert.equal(db.state(user, team).gatewayLab, true)
  install()
  assert.equal(db.state(user, team).gatewayLab, false)
  approve()
  const emergency = (op: 'stop' | 'resume') => {
    const { team: space, me } = db.space(user, team)
    saveBusinessSettings(db, space, me, {
      op,
      kind: 'team',
      key: team,
      reason: '团队例行演练',
      rev: space.business?.revision || 0,
    })
  }
  emergency('stop')
  await assert.rejects(run(), denied)
  emergency('resume')
  await assert.rejects(run(), denied)
  const replacement = approve()
  assert.equal(replacement.grants.filter((g) => g.status === 'revoked').length, 1)
  const routes = process.env.MIRA_BROKER_ROUTES
  delete process.env.MIRA_BROKER_ROUTES
  await assert.rejects(run(), denied)
  const stale = api({ op: 'list' }).grants.find((g) => g.status === 'stale')!
  assert.ok(stale.canRevoke)
  api({ op: 'revoke', id: stale.id, at: stale.at })
  process.env.MIRA_BROKER_ROUTES = routes!
  await assert.rejects(run(), denied)
  assert.deepEqual(events, [])
})

test('换票拒绝后不访问接口，不返回任何业务结果', async (t) => {
  const { install, approve, run, claims, events } = setup(t)
  install()
  approve()
  claims.subject = 'other'
  await assert.rejects(run(), /验证失败/)
  assert.deepEqual(events, [])
})

// Route the public test origin through a loopback reverse proxy without
// making network requests to a live issuer or a business system.
async function relay(req: Request, port: number) {
  const url = new URL(req.url)
  const body = req.body ? Buffer.from(await req.arrayBuffer()) : undefined
  return new Promise<Response>((resolve, reject) => {
    const out = request(
      {
        hostname: '127.0.0.1',
        port,
        path: url.pathname,
        method: req.method,
        headers: { ...Object.fromEntries(req.headers), host: url.host },
      },
      (r) => {
        const chunks: Buffer[] = []
        r.on('data', (c) => chunks.push(c))
        r.on('end', () =>
          resolve(
            new Response(r.statusCode === 202 ? null : Buffer.concat(chunks), {
              status: r.statusCode,
              headers: { 'content-type': String(r.headers['content-type'] || '') },
            }),
          ),
        )
      },
    )
    out.on('error', reject)
    out.end(body)
  })
}
test('官方 MCP 客户端通过实际 NestJS 路由初始化、列出授权工具并取得字段白名单内结果', async (t) => {
  const { db, install, approve, remote, path, events } = setup(t)
  install()
  approve()
  const server = await application(db, { origin })
  const client = new Client({ name: '门店报表', version: '1.0.0' })
  try {
    server.listen(0, '127.0.0.1')
    await once(server, 'listening')
    const port = (server.address() as AddressInfo).port
    globalThis.fetch = async (u, init) => {
      const req = new Request(u, init)
      return new URL(req.url).origin === origin ? relay(req, port) : remote(req)
    }
    const transport = new StreamableHTTPClientTransport(new URL(origin + path), {
      requestInit: { headers: { Authorization: 'Bearer ' + upstream } },
    })
    await client.connect(transport)
    const tools = await client.listTools()
    assert.deepEqual(
      tools.tools.map((x) => x.name),
      [tool],
    )
    const answer = await client.callTool({ name: tool, arguments: { sku: 'A01' } })
    assert.deepEqual(answer.structuredContent, { remaining: 27 })
    assert.deepEqual(events, ['exchange', 'query'])
  } finally {
    await client.close()
    await server.dispose()
  }
})
