import test, { type TestContext } from 'node:test'
import assert from 'node:assert/strict'
import { createHash, generateKeyPairSync, sign } from 'node:crypto'
import { Store } from '../../../src/infrastructure/storage/store.ts'
import { Runtime } from '../../../src/modules/runtime/runtime.ts'
import { importFromSource } from '../../../src/modules/skills/skills.ts'
import { discover } from '../../../src/modules/mcp/mcp.ts'
import { Suspension } from '../../../src/modules/operations/program.ts'
import type { TaskStep } from '@mira/domain/execution'
import { messageRequest, delegate } from '../../../src/protocols/a2a.ts'
import { authorization } from '../../../src/modules/connections/registry.ts'
import { egressApi } from '../../../src/modules/connections/egress.ts'
import { allowDestination } from '../../../../../tests/fixtures/allow-destination.ts'
import { EnterpriseLogin } from '../../../src/modules/identity/oidc.ts'
import { generate } from '../../../src/modules/models/models.ts'
import { digest } from '../../../src/domain/core.ts'
import { emptyConfig, type Action } from '@mira/domain/types'

function fixture(t: TestContext) {
  const db = new Store(':memory:', () => [
    { id: 'local', provider: 'local', name: 'test', context: 8192, ready: true },
  ])
  const session = db.onboard(),
    user = session.user,
    team = db.profile(user).teams[0].id,
    other = db.profile(user).teams[1].id
  const initialFetch = globalThis.fetch
  t.after(() => {
    globalThis.fetch = initialFetch
    db.db.close()
  })
  const act = (x: Action, space = team, as = user) => db.execute(as, { ...x, team: space }) as string
  const create = (kind: string, extra: Record<string, unknown> = {}) =>
    act({
      op: 'connector.save',
      name: '业务入口 ' + kind,
      kind,
      url: 'https://fixture.test/' + kind,
      key: 'test-only-secret',
      ...extra,
    })
  const info = () => db.space(user, team)
  const member = (role = 'member') => {
    const id = db.onboard().user
    act({ op: 'team.join', code: act({ op: 'invite', role }) }, team, id)
    return id
  }
  return { db, session, team, user, act, create, info, other, member }
}
function env(t: TestContext, values: Record<string, string>) {
  for (const [k, v] of Object.entries(values)) {
    const prev = process.env[k]
    process.env[k] = v
    t.after(() => {
      if (prev === undefined) delete process.env[k]
      else process.env[k] = prev
    })
  }
}
test('连接由部署者登记，授权团队独立，可替换密钥、停用与删除，响应与日志不含明文', (t) => {
  const { db, create, user, act, team, other, member } = fixture(t)
  const another = member('editor')
  assert.throws(
    () =>
      act(
        { op: 'connector.save', kind: 'chat', url: 'https://gateway.test', name: '一', model: 'test' },
        db.profile(another).teams.find((t) => t.role === 'owner')!.id,
        another,
      ),
    /部署管理员/,
  )
  assert.throws(() => create('mcp', { url: 'https://fixture.test/path?query=demo' }), /参数/)
  const id = create('responses', { model: 'test', inputPrice: 1.2, outputPrice: 1.5 })
  const c = db.registry.list(team)[0]
  assert.equal(c.keySet, true)
  assert.equal(db.registry.get(other, id), undefined)
  assert.equal(db.registry.get(team, id)?.key, 'test-only-secret')
  assert.doesNotMatch(
    JSON.stringify([
      db.registry.list(team),
      db.state(user),
      db.db.prepare('SELECT secret FROM connections').all(),
    ]),
    /test-only-secret/,
  )
  assert.throws(() => act({ ...c, url: 'https://different.test', op: 'connector.save' }), /地址固定/)
  act({ ...c, key: 'replacement', op: 'connector.save' })
  assert.equal(db.registry.get(team, id)?.key, 'replacement')
  const next = db.registry.list(team)[0]
  assert.throws(() => act({ ...c, op: 'connector.toggle' }), /变化/)
  act({ ...next, op: 'connector.toggle' })
  assert.equal(db.providers(team).find((p) => p.id === id)?.ready, false)
  assert.equal(db.registry.get(team, id), undefined)
  act({ ...db.registry.list(team)[0], op: 'connector.remove' })
  assert.equal(db.registry.list(team).length, 0)
})
test('Chat Completions 网关解析 SSE、JSON、Token 用量及失败响应', async (t) => {
  const { db, team, create } = fixture(t)
  const id = create('chat', { model: 'my-model' })
  const endpoint = db.registry.get(team, id),
    model = db.providers(team).find((m) => m.id === id)!
  let type = 'sse'
  globalThis.fetch = async (resource, init) => {
    const req = new Request(resource, init),
      body = await req.json()
    assert.equal(req.url, 'https://fixture.test/chat/chat/completions')
    assert.equal(req.headers.get('authorization'), 'Bearer test-only-secret')
    assert.equal(body.model, 'my-model')
    assert.equal(body.messages[0].role, 'system')
    assert.equal(body.messages[1].content, '上轮输入')
    assert.equal(req.redirect, 'error')
    const usage = { prompt_tokens: 8, completion_tokens: 12, total_tokens: 20 }
    if (type === 'json')
      return Response.json({ choices: [{ message: { content: '最终回答' }, finish_reason: 'stop' }], usage })
    if (type === 'failed') return Response.json({ error: { message: 'credential' } })
    const stream =
      [
        { choices: [{ delta: { content: '流式' } }] },
        { choices: [{ delta: { content: '回复' }, finish_reason: 'stop' }] },
        { choices: [], usage },
      ]
        .map((r) => 'data: ' + JSON.stringify(r) + '\r\n\r\n')
        .join('') + 'data: [DONE]\r\n\r\n'
    return new Response(stream, { headers: { 'Content-Type': 'text/event-stream' } })
  }
  let input = 0,
    output = 0
  const ask = () =>
    generate({
      model,
      endpoint,
      system: '系统',
      history: [{ role: 'user', text: '上轮输入' }],
      text: '问题',
      signal: AbortSignal.timeout(1000),
      usage: (a, b) => {
        input = a
        output = b
      },
      emit: () => {},
    })
  assert.deepEqual(await ask(), { text: '流式回复', tokens: 20 })
  assert.equal(input, 8)
  assert.equal(output, 12)
  type = 'json'
  assert.deepEqual(await ask(), { text: '最终回答', tokens: 20 })
  type = 'failed'
  await assert.rejects(ask(), /请求失败/)
})
test('接入 RAGFlow 后经 MCP 读取限定数据集，仅选中片段进入模型', async (t) => {
  const { db, team, user, act, create } = fixture(t)
  const source = create('ragflow', { datasets: ['ds-test'] })
  await allowDestination((x) => egressApi(db, user, { team, ...x }), source, 'search')
  const service = await discover(team, source, db.registry.get(team, source), db.identity(user, team))
  assert.deepEqual(service.allowed, [])
  db.execute(user, { op: 'service.add', team }, service)
  const caps = [service.capabilities[0].id]
  act({ op: 'service.update', id: service.id, at: service.at, enabled: true, allowed: caps })
  act({
    op: 'kb.policy',
    id: service.id,
    scope: 'selected',
    at: db.space(user, team).team.services.find((k) => k.id === service.id)!.at,
    revision: 0,
    wholeConfirmed: true,
    grants: [{ id: user, level: 'read' }],
  })
  const config = {
    ...emptyConfig('local'),
    name: '制度查询',
    prompt: '按制度回答',
    services: [{ id: service.id, caps }],
  }
  const id = act({ op: 'agent.save', config })
  act({ op: 'agent.publish', id, rev: 1, audience: 'team', note: '' })
  globalThis.fetch = async (input, init) => {
    const req = new Request(input, init)
    assert.equal(req.headers.get('authorization'), 'Bearer test-only-secret')
    assert.equal(req.url, 'https://fixture.test/ragflow/api/v1/retrieval')
    assert.deepEqual((await req.json()).dataset_ids, ['ds-test'])
    return Response.json({
      code: 0,
      data: {
        chunks: [{ document_name: '制度编号 R02', content: '周三交接，查看签收人。', similarity: 0.83 }],
      },
    })
  }
  let system = ''
  const rt = new Runtime(db, async (g) => {
    system = g.system
    return { text: '周三', tokens: 9 }
  })
  const events: any[] = []
  await rt.run(user, { team, id, mode: 'live', rev: 1, text: '何时交接' }, AbortSignal.timeout(2000), (e) =>
    events.push(e),
  )
  assert.equal(events.at(-1)?.type, 'done')
  assert.match(system, /周三交接/)
  assert.match(system, /制度编号 R02/)
  assert.doesNotMatch(system, /test-only-secret|ds-test|fixture.test/)
})
test('身份代理按目标及登录用户换取短期凭据，不接受缺失的企业身份或不匹配的受众', async (t) => {
  env(t, {
    MIRA_BROKER_URL: 'https://auth.example.test/exchange',
    MIRA_BROKER_KEY: 'broker-test',
    MIRA_BROKER_TARGETS: 'dealer,supplier',
    MIRA_BROKER_ALLOW_LOCAL: '0',
  })
  const { db, team, act } = fixture(t)
  const code = act({ op: 'invite', role: 'member' })
  const user = db.federated('https://issuer.example.test', 's-1', '小林', code).user
  const identity = db.identity(user, team, 'trace-demo')
  const signal = AbortSignal.timeout(1000)
  let audience = 'supplier'
  globalThis.fetch = async (input, init) => {
    const r = new Request(input, init)
    const body = await r.json()
    assert.equal(r.headers.get('authorization'), 'Bearer broker-test')
    assert.equal(body.subject, 's-1')
    assert.equal(body.target, 'supplier')
    assert.equal(body.team, team)
    assert.equal(body.trace, 'trace-demo')
    return Response.json({ access_token: 'temporary', audience, expires_in: 120 })
  }
  assert.deepEqual(await authorization({ target: 'supplier' }, identity, signal), {
    Authorization: 'Bearer temporary',
  })
  await assert.rejects(authorization({ target: 'supplier' }, { team, user }, signal), /单点登录/)
  audience = 'dealer'
  await assert.rejects(authorization({ target: 'supplier' }, identity, signal), /短期访问凭据/)
  assert.doesNotMatch(JSON.stringify(db.state(user)), /temporary|broker-test|s-1"/)
})
test('MCP Skills 扩展协商、完整性清单、正文与参考文件导入，Git 原始文件同样可验证来源', async (t) => {
  const { db, act, team, user, create, info } = fixture(t)
  const source = create('mcp')
  const uri = 'skill://handbook/SKILL.md'
  const markdown = '---\nname: handbook\ndescription: 工作规范\n---\n检查签收单'
  const files: Record<string, string> = {
    [uri]: markdown,
    'skill://handbook/references/rule.md': '签收人确认',
  }
  let bad = false,
    negotiated = false
  globalThis.fetch = async (resource, init) => {
    const req = new Request(resource, init)
    assert.equal(req.headers.get('authorization'), 'Bearer test-only-secret')
    if (req.url.endsWith('/skill')) return new Response(markdown)
    if (req.method === 'GET') return new Response(null, { status: 405 })
    const { method, id, params } = await req.json()
    let result: any
    if (method === 'initialize') {
      negotiated = !!params.capabilities.extensions?.['io.modelcontextprotocol/skills']
      result = {
        protocolVersion: params.protocolVersion,
        serverInfo: { name: 'provider', version: '1.0' },
        capabilities: { resources: {}, extensions: { 'io.modelcontextprotocol/skills': {} } },
      }
    } else if (method === 'notifications/initialized') return new Response(null, { status: 202 })
    else if (method === 'resources/list')
      result = { resources: [{ uri: 'resource://test/intro', name: '说明' }] }
    else if (method === 'skills/list')
      result = {
        resultType: 'complete',
        cacheScope: 'private',
        ttlMs: 0,
        skills: [
          {
            uri,
            frontmatter: { name: 'handbook', description: '工作规范' },
            resources: Object.entries(files).map(([u, f]) => ({
              uri: u,
              size: Buffer.byteLength(f),
              digest: 'sha256:' + digest(f),
            })),
          },
        ],
      }
    else if (method === 'resources/read')
      result = { contents: [{ uri: params.uri, text: bad ? '已变更' : files[params.uri] }] }
    else throw new Error('未知方法 ' + method)
    return Response.json({ jsonrpc: '2.0', id, result })
  }
  const service = await discover(team, source, db.registry.get(team, source), db.identity(user, team))
  db.execute(user, { op: 'service.add', team }, service)
  const get = (x: any) =>
    importFromSource(db, info().team, info().me, { op: 'get', source, ...x }) as Promise<any>
  await assert.rejects(get({}), /来源未启用/)
  assert.ok(service.offersSkills)
  act({ op: 'service.update', id: service.id, at: service.at, enabled: true, allowed: [], allowSkills: true })
  const list = await get({})
  assert.ok(negotiated)
  assert.equal(list.list[0].uri, uri)
  const pack = await get({ uri })
  assert.equal(pack.skill.content, '检查签收单')
  assert.equal(pack.files[0].text, '签收人确认')
  const id = act({
    op: 'skill.save',
    ...pack.skill,
    files: pack.files,
    receipt: pack.receipt,
    scope: 'personal',
  })
  const version = info().team.skills.find((s) => s.id === id)!.versions[0]
  assert.ok(version.origin?.includes(source) && version.origin.includes(uri))
  assert.doesNotMatch(version.origin!, /已修改/)
  bad = true
  await assert.rejects(get({ uri }), /摘要不一致/)
  const git = create('skill')
  const raw = await get({ source: git })
  assert.deepEqual(raw.skill, pack.skill)
})
test('远端 A2A 同源发现，查询 503 退避后仅续查原编号，取消等待回执', async (t) => {
  const { db, create, user, team } = fixture(t)
  const id = create('a2a')
  const methods: string[] = []
  let errors = 1,
    working = false,
    cancelled = false
  globalThis.fetch = async (resource, init) => {
    const req = new Request(resource, init)
    assert.equal(req.headers.get('authorization'), 'Bearer test-only-secret')
    if (req.method === 'GET') {
      assert.equal(req.url, 'https://fixture.test/a2a/.well-known/agent-card.json')
      return Response.json({
        name: '协作方',
        version: '1.0.0',
        supportedInterfaces: [
          { url: 'https://fixture.test/a2a', protocolBinding: 'JSONRPC', protocolVersion: '1.0' },
        ],
        defaultInputModes: ['text/plain'],
        defaultOutputModes: ['text/plain'],
      })
    }
    const message = await req.json()
    methods.push(message.method)
    if (message.method === 'SendMessage')
      return Response.json({
        jsonrpc: '2.0',
        id: message.id,
        result: { task: { id: 'x', contextId: 'test', status: { state: 'TASK_STATE_WORKING' } } },
      })
    assert.equal(message.params.id, 'x')
    if (message.method === 'GetTask' && errors-- > 0) return new Response('服务暂时不可用', { status: 503 })
    if (message.method === 'CancelTask' && !cancelled) return new Response(null, { status: 503 })
    return Response.json({
      jsonrpc: '2.0',
      id: message.id,
      result: {
        id: 'x',
        contextId: 'test',
        status: {
          state: cancelled ? 'TASK_STATE_CANCELED' : working ? 'TASK_STATE_WORKING' : 'TASK_STATE_COMPLETED',
        },
        artifacts: [{ artifactId: 'r', parts: [{ text: '委派结论' }] }],
      },
    })
  }
  const result = await delegate(
    db.registry.get(team, id)!,
    db.identity(user, team),
    messageRequest('核对信息', undefined, true),
    AbortSignal.timeout(5000),
    () => {},
  )
  assert.equal(result, '委派结论')
  assert.deepEqual(methods, ['SendMessage', 'GetTask', 'GetTask'])
  methods.splice(0)
  errors = 3
  let step: TaskStep = {
    id: 'step',
    at: 1,
    updated: 1,
    status: 'running',
    kind: 'agent',
    label: '核对',
    route: 'root',
    name: 'A1',
    args: {},
    binding: 'x',
  }
  const follow = (resume: boolean, cancel = false) =>
    delegate(
      db.registry.get(team, id)!,
      db.identity(user, team),
      messageRequest('核对信息', undefined, true),
      AbortSignal.timeout(5000),
      () => {},
      undefined,
      { step, async save() {}, resume, canPause: true, cancel },
    )
  await assert.rejects(follow(false), Suspension)
  assert.equal(step.status, 'input')
  assert.equal(step.remoteId, 'x')
  step = structuredClone(step)
  assert.equal(await follow(true), '委派结论')
  assert.deepEqual(methods, ['SendMessage', 'GetTask', 'GetTask', 'GetTask', 'GetTask'])
  working = true
  await follow(true, true)
  assert.equal(step.status, 'pending')
  cancelled = true
  await follow(true, true)
  assert.equal(step.status, 'cancelled')
  assert.equal(methods.filter((m) => m === 'CancelTask').length, 1)
  assert.equal(methods.filter((m) => m === 'SendMessage').length, 1)
})
test('企业 OIDC 使用 PKCE、一次性状态与新成员邀请，后续以 issuer 与 subject 识别', async (t) => {
  const { db, act, team } = fixture(t)
  const issuer = 'https://identity.example.test/realms/test'
  const base = 'https://mira.example.test'
  env(t, {
    MIRA_OIDC_ISSUER: issuer,
    MIRA_OIDC_CLIENT_ID: 'mira-web',
    MIRA_OIDC_CLIENT_SECRET: 'identity-secret',
  })
  const sso = new EnterpriseLogin()
  const { privateKey, publicKey } = generateKeyPairSync('rsa', { modulusLength: 2048 })
  const encode = (v: unknown) => Buffer.from(JSON.stringify(v)).toString('base64url')
  let nonce = '',
    challenge = ''
  globalThis.fetch = async (input, init) => {
    const req = new Request(input, init)
    const url = req.url
    if (url.endsWith('/.well-known/openid-configuration'))
      return Response.json({
        issuer,
        authorization_endpoint: issuer + '/auth',
        token_endpoint: issuer + '/token',
        jwks_uri: issuer + '/certs',
        response_types_supported: ['code'],
        subject_types_supported: ['public'],
        id_token_signing_alg_values_supported: ['RS256'],
      })
    if (url.endsWith('/certs'))
      return Response.json({
        keys: [{ ...publicKey.export({ format: 'jwk' }), alg: 'RS256', kid: 'fixture', use: 'sig' }],
      })
    assert.equal(url, issuer + '/token')
    const body = new URLSearchParams(await req.text())
    assert.equal(body.get('redirect_uri'), base + '/api/oidc/callback')
    assert.equal(createHash('sha256').update(body.get('code_verifier')!).digest('base64url'), challenge)
    const now = Math.floor(Date.now() / 1000)
    const jwt =
      encode({ alg: 'RS256', kid: 'fixture' }) +
      '.' +
      encode({
        iss: issuer,
        sub: 'subject-A',
        aud: 'mira-web',
        iat: now,
        exp: now + 60,
        nonce,
        name: '外部成员',
      })
    const signature = sign('RSA-SHA256', Buffer.from(jwt), privateKey).toString('base64url')
    return Response.json({
      token_type: 'Bearer',
      access_token: 'oidc-test',
      id_token: jwt + '.' + signature,
      expires_in: 60,
    })
  }
  const begin = async (code?: string) => {
    const { url, ticket } = await sso.start(base, code)
    const query = new URL(url).searchParams
    nonce = query.get('nonce')!
    challenge = query.get('code_challenge')!
    const cb = new URL(base + '/api/oidc/callback')
    cb.searchParams.set('code', 'fixture-code')
    cb.searchParams.set('state', query.get('state')!)
    return { ticket, cb }
  }
  const a = await begin()
  await assert.rejects(sso.finish(db, a.ticket, a.cb), /邀请码/)
  const b = await begin(act({ op: 'invite', role: 'editor' }))
  const result = await sso.finish(db, b.ticket, b.cb)
  assert.equal(db.space(result.user, team).me.role, 'editor')
  await assert.rejects(sso.finish(db, b.ticket, b.cb), /过期/)
  const c = await begin()
  assert.equal((await sso.finish(db, c.ticket, c.cb)).user, result.user)
  assert.equal(db.identity(result.user, team).subject, 'subject-A')
})

test('身份代理可按接入地址绑定受众，登记、轮换和实际调用都必须满足路由', async (t) => {
  env(t, {
    MIRA_BROKER_URL: 'https://sso.example.test/exchange',
    MIRA_BROKER_KEY: 'service-secret',
    MIRA_BROKER_TARGETS: 'ignored',
    MIRA_BROKER_ROUTES: JSON.stringify({ inventory: 'https://fixture.test/mcp' }),
    MIRA_BROKER_ALLOW_LOCAL: '0',
  })
  const { team, db, create, act } = fixture(t)
  const user = db.federated(
    'https://issuer.example.test',
    'staff-1',
    '成员',
    act({ op: 'invite', role: 'editor' }),
  ).user
  const actor = db.identity(user, team)
  const signal = AbortSignal.timeout(2000)
  assert.throws(() => create('mcp', { target: 'ignored', key: '' }), /未登记/)
  assert.throws(
    () => create('mcp', { target: 'inventory', key: '', url: 'https://fixture.test/other' }),
    /不匹配/,
  )
  const id = create('mcp', { target: 'inventory', key: '' })
  const ep = db.registry.get(team, id)!
  let calls = 0,
    token = 'short-term'
  globalThis.fetch = async (input, init) => {
    const req = new Request(input, init),
      body = await req.json()
    calls++
    assert.equal(body.resource, ep.url)
    assert.equal(body.target, 'inventory')
    assert.equal(body.subject, 'staff-1')
    return Response.json({ audience: 'inventory', expires_in: 60, access_token: token })
  }
  assert.deepEqual(await authorization(ep, actor, signal), { Authorization: 'Bearer short-term' })
  token = 'invalid\nline'
  await assert.rejects(authorization(ep, actor, signal), /短期访问凭据/)
  await assert.rejects(authorization({ ...ep, team: 'other' }, actor, signal), /未授权/)
  process.env.MIRA_BROKER_ROUTES = JSON.stringify({ inventory: 'https://fixture.test/other' })
  await assert.rejects(authorization(ep, actor, signal), /不匹配/)
  assert.equal(calls, 2)
})
test('个人身份经 ContextForge 时必须有两份独立授权，锁定虚拟服务并支持单独轮换网关凭据', async (t) => {
  const url = 'https://fixture.test/servers/test/mcp'
  env(t, {
    MIRA_KEYCLOAK_ROUTES: JSON.stringify({ stock: url }),
    MIRA_OIDC_CLIENT_ID: 'mira',
    MIRA_OIDC_ISSUER: 'https://issuer.test',
    MIRA_OIDC_CLIENT_SECRET: 'fixture-oidc',
    MIRA_BROKER_TARGETS: 'unpinned',
    MIRA_BROKER_URL: 'https://broker.test',
    MIRA_BROKER_KEY: 'fixture',
    MIRA_BROKER_ROUTES: '',
  })
  const { team, db, create, act, user } = fixture(t)
  const fields = { url, target: 'stock', key: 'fixture-gateway-token', viaContextForge: true }
  assert.throws(() => create('mcp', { ...fields, viaContextForge: false }), /不可混用/)
  assert.throws(() => create('mcp', { ...fields, target: 'unpinned' }), /完整的网关地址/)
  assert.throws(() => create('mcp', { ...fields, key: '' }), /网关凭据/)
  assert.throws(() => create('a2a', fields), /MCP 网关/)
  assert.throws(() => create('mcp', { ...fields, url: url + '2' }), /不匹配/)
  const id = create('mcp', fields)
  const channel = db.registry.list(team).find((x) => x.id === id)!
  assert.equal(channel.viaContextForge, true)
  assert.ok(!JSON.stringify([channel, db.state(user, team)]).includes(fields.key))
  const ep = db.registry.get(team, id)!
  const signal = AbortSignal.timeout(5000)
  let exchanges = 0
  const actor = {
    user,
    team,
    subject: 'personal',
    exchange: async (audience: string) => {
      assert.equal(audience, 'stock')
      return 'short-' + ++exchanges
    },
  }
  await assert.rejects(authorization(ep, undefined, signal), /未授权/)
  await assert.rejects(authorization(ep, { ...actor, team: 'another' }, signal), /未授权/)
  await assert.rejects(authorization(ep, { ...actor, exchange: undefined }, signal), /企业登录/)
  await assert.rejects(authorization({ ...ep, key: undefined }, actor, signal), /配置不完整/)
  await assert.rejects(authorization({ ...ep, kind: 'a2a' }, actor, signal), /配置不完整/)
  assert.equal(exchanges, 0)
  assert.deepEqual(await authorization(ep, actor, signal), {
    Authorization: 'Bearer ' + fields.key,
    'X-Upstream-Authorization': 'Bearer short-1',
  })
  assert.throws(() => act({ ...channel, op: 'connector.save', viaContextForge: false }), /固定/)
  assert.throws(() => act({ ...channel, op: 'connector.save', clearKey: true }), /网关凭据/)
  act({ ...channel, op: 'connector.save', key: 'rotated-gateway' })
  assert.deepEqual(await authorization(db.registry.get(team, id)!, actor, signal), {
    Authorization: 'Bearer rotated-gateway',
    'X-Upstream-Authorization': 'Bearer short-2',
  })
  process.env.MIRA_KEYCLOAK_ROUTES = JSON.stringify({ stock: url + '/moved' })
  await assert.rejects(authorization(ep, actor, signal), /不匹配/)
  assert.equal(exchanges, 2)
})
test('邀请登录默认限时，部署者能调整本机登录有效期', (t) => {
  env(t, { MIRA_REQUIRE_LOGIN: '1', MIRA_SESSION_HOURS: '' })
  const first = fixture(t)
  assert.equal(first.session.age, 12 * 3600)
  process.env.MIRA_SESSION_HOURS = '2'
  const next = fixture(t)
  assert.equal(next.session.age, 7200)
  assert.equal(next.db.session(next.session.token), next.user)
  process.env.MIRA_SESSION_HOURS = '0'
  assert.throws(() => new Store(':memory:'), /MIRA_SESSION_HOURS/)
})
