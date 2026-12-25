import test from 'node:test'
import assert from 'node:assert/strict'
import { once } from 'node:events'
import type { AddressInfo } from 'node:net'
import { createServer } from 'node:http'

test('远程模型适配器按团队启用，兼容 Responses 流、JSON 以及错误响应', async (t) => {
  const remote = createServer(async (req, res) => {
    assert.equal(req.url, '/v1/responses')
    let body = ''
    for await (const chunk of req) body += chunk
    const message = JSON.parse(body)
    assert.equal(message.store, false)
    assert.equal(message.instructions, '假设角色')
    const sample = message.input.at(-1).content
    if (sample === 'JSON') {
      res.setHeader('Content-Type', 'application/json')
      res.end(
        JSON.stringify({
          output: [{ content: [{ type: 'output_text', text: 'JSON 回复' }] }],
          usage: { total_tokens: 20 },
        }),
      )
    } else if (sample === 'error') {
      res.writeHead(503)
      res.end('untrusted-provider-details')
    } else {
      res.writeHead(200, { 'Content-Type': 'text/event-stream' })
      res.write(
        'event: response.output_text.delta\r\ndata: {"type":"response.output_text.delta","delta":"流式"}\r\n\r\n',
      )
      res.write('data: {"type":"response.output_text.delta","delta":"回复"}\n\n')
      res.end(
        'data: {"type":"response.completed","response":{"status":"completed","usage":{"total_tokens":13}}}\n\n',
      )
    }
  })
  remote.listen(0, '127.0.0.1')
  await once(remote, 'listening')
  t.after(() => remote.close())
  process.env.RESPONSES_BASE_URL = 'http://127.0.0.1:' + (remote.address() as AddressInfo).port + '/v1'
  process.env.RESPONSES_TEAMS = 'sample'
  process.env.RESPONSES_MODEL = 'fixture'
  delete process.env.RESPONSES_API_KEY
  const mod: typeof import('../../../src/modules/models/models.ts') = await import(
    '../../../src/modules/models/models.ts?isolated=' + Date.now()
  )
  const local = mod.providers('other')
  assert.ok(local.some((m) => m.id === 'local'))
  assert.ok(local.every((m) => m.provider === 'local'))
  const allowed = mod.providers('sample')
  assert.deepEqual(
    allowed.filter((m) => m.provider === 'local'),
    local,
  )
  const remoteModels = allowed.filter((m) => m.provider !== 'local')
  assert.equal(remoteModels.length, 1)
  const [model] = remoteModels
  assert.equal(model.provider, 'responses')
  assert.equal(model.name, 'fixture')
  const request = async (text: string) =>
    mod.generate({
      model,
      text,
      system: '假设角色',
      history: [],
      emit: () => {},
      signal: AbortSignal.timeout(2000),
    })
  assert.deepEqual(await request('stream'), { text: '流式回复', tokens: 13 })
  assert.deepEqual(await request('JSON'), { text: 'JSON 回复', tokens: 20 })
  await assert.rejects(request('error'), /HTTP 503/)
})
