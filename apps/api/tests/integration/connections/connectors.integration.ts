import test from 'node:test'
import assert from 'node:assert/strict'

// Drive the real SDK HTTP transport against a deterministic, offline response fixture.
test('远程 MCP 仅在管理员登记的团队可用，操作签名变化时需要重新授权', async (t) => {
  const endpoint = 'https://fixture.example.test/mcp'
  process.env.MIRA_MCP = JSON.stringify([
    {
      name: '文档源',
      description: '测试接口',
      teams: ['enabled-team'],
      url: endpoint,
      tokenEnv: 'QA_MCP_TOKEN',
    },
  ])
  process.env.QA_MCP_TOKEN = 'fixture-only'
  const oldFetch = globalThis.fetch
  t.after(() => {
    globalThis.fetch = oldFetch
    delete process.env.MIRA_MCP
    delete process.env.QA_MCP_TOKEN
  })
  const { teamSources } = await import('../../../src/infrastructure/config/mcp.ts')
  const { discover, fetchContext } = await import('../../../src/modules/mcp/mcp.ts')
  const source = teamSources('enabled-team').find((s) => s.type === 'http')!
  assert.ok(source)
  assert.equal(
    teamSources('unrelated-team').find((s) => s.id === source.id),
    undefined,
  )
  await assert.rejects(discover('unrelated-team', source.id), /找不到/)
  let changed = false,
    calls = 0
  const seen: string[] = []
  globalThis.fetch = async (resource, init) => {
    const req = new Request(resource, init)
    assert.equal(req.url, endpoint)
    assert.equal(req.headers.get('authorization'), 'Bearer fixture-only')
    assert.equal(req.redirect, 'error')
    if (req.method === 'GET') return new Response(null, { status: 405 })
    assert.equal(req.method, 'POST')
    const message = await req.json()
    const { params, id, method } = message
    seen.push(method)
    let result
    if (method === 'initialize')
      result = {
        protocolVersion: params.protocolVersion,
        serverInfo: { name: 'test', version: '1.0' },
        capabilities: { resources: {}, tools: {} },
      }
    else if (method === 'notifications/initialized') return new Response(null, { status: 202 })
    else if (method === 'resources/list')
      result = { resources: [{ name: '值班表', uri: 'fixture://manual' }] }
    else if (method === 'tools/list')
      result = {
        tools: [
          {
            name: 'find',
            description: changed ? '新版描述' : '只读搜索',
            inputSchema: { type: 'object', properties: { q: { type: 'string' } } },
          },
        ],
      }
    else if (method === 'resources/read')
      result = { contents: [{ uri: 'fixture://manual', text: '示例内容' }] }
    else if (method === 'tools/call') {
      calls++
      result = { content: [{ type: 'text', text: '找到 ' + params.arguments.q }] }
    } else throw Error('不支持的请求')
    return Response.json({ jsonrpc: '2.0', id, result })
  }
  const service = await discover('enabled-team', source.id)
  assert.ok(seen.includes('initialize'))
  assert.deepEqual(service.allowed, [])
  assert.equal(service.capabilities.length, 2)
  assert.doesNotMatch(JSON.stringify(service), /fixture-only|QA_MCP_TOKEN|example\.test/)
  const tool = service.capabilities.find((c) => c.kind === 'tool')!
  const op = { service: service.id, cap: tool.id, args: { q: '货架' } }
  const read = (request?: typeof op) =>
    fetchContext('enabled-team', service, service.capabilities, request, AbortSignal.timeout(3000), () => {})
  await assert.rejects(read(), /重新授权/)
  service.allowed = service.capabilities.map((c) => c.id)
  const docs = await read()
  assert.deepEqual(
    docs.map((s) => s.text),
    ['示例内容'],
  )
  assert.equal(calls, 0)
  assert.deepEqual(
    (await read(op)).map((s) => s.text),
    ['示例内容', '找到 货架'],
  )
  changed = true
  await assert.rejects(read(op), /重新授权/)
  assert.equal(calls, 1)
  delete process.env.QA_MCP_TOKEN
  await assert.rejects(read(), /令牌未配置/)
})
