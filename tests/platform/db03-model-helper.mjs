import assert from 'node:assert/strict'
import { createServer } from 'node:http'
import { once } from 'node:events'
import { key } from './fixture.mjs'

export const modelsPath = '/api/v1/models/'
export const connectionsPath = '/api/v1/connections/'
export const modelDraft = {
  requestId: 'basic-draft',
  id: 'basic',
  connectionId: 'inference',
  connectionRevision: 1,
  model: 'answer-local',
  maxOutput: 256,
  contextLimit: 8192,
  expectedRevision: 0,
}
export const probe = { id: modelDraft.id, requestId: 'first-probe', expectedRevision: 1 }

/**
 * @param {import('node:test').TestContext} t
 * @param {{env: Record<string, string>, config: {tenants: {targets?: object[]}[]}}} f
 * @param {{ kind?: string, response?: string | null, keyEnv?: string }} [options]
 */
export async function modelServer(
  t,
  f,
  { kind = 'local', response = '库存已核对', keyEnv = 'MODEL_LOCAL_FIXTURE' } = {},
) {
  const calls = []
  const state = { response }
  f.env[keyEnv] = key()
  const server = createServer(async (req, res) => {
    const body = []
    for await (const chunk of req) body.push(chunk)
    const request = JSON.parse(Buffer.concat(body).toString('utf8'))
    const valid =
      req.url === '/v1/chat/completions' && req.headers.authorization === 'Bearer ' + f.env[keyEnv]
    calls.push({ request, valid, origin: req.headers['x-mira-origin'] })
    if (!valid) return res.writeHead(401).end()
    if (state.response === null) return res.destroy()
    await state.pause?.()
    if (request.stream) {
      res.setHeader('Content-Type', 'text/event-stream')
      const send = (choices, usage) =>
        res.write(
          'data: ' +
            JSON.stringify({
              id: 'answer-' + calls.length,
              object: 'chat.completion.chunk',
              created: 12345678,
              model: request.model,
              choices,
              usage,
            }) +
            '\n\n',
        )
      const parts = state.parts ?? [state.response]
      for (const [index, content] of parts.entries()) {
        send([
          {
            index: 0,
            delta: { ...(index === 0 ? { role: 'assistant' } : {}), content },
            finish_reason: null,
          },
        ])
        await state.partial?.(index)
      }
      if (state.truncate) return res.end()
      send([{ index: 0, delta: {}, finish_reason: 'stop' }])
      send([], { prompt_tokens: 6, completion_tokens: 4, total_tokens: 10 })
      return res.end('data: [DONE]\n\n')
    }
    res.setHeader('content-type', 'application/json')
    return res.end(
      JSON.stringify({
        id: 'answer-' + calls.length,
        object: 'chat.completion',
        created: 12345678,
        model: request.model,
        choices: [
          { index: 0, message: { role: 'assistant', content: state.response }, finish_reason: 'stop' },
        ],
        usage: state.usage ?? { prompt_tokens: 6, completion_tokens: 4, total_tokens: 10 },
      }),
    )
  })
  server.listen(0, '127.0.0.1')
  await once(server, 'listening')
  t.after(() => {
    server.close()
    server.closeAllConnections()
  })
  const address = server.address()
  assert.ok(address && typeof address !== 'string')
  const target = {
    ref: 'provider-a',
    kind,
    url: 'http://127.0.0.1:' + address.port,
    keyEnv,
    timeoutMs: 3000,
    unitE8: 1,
  }
  f.config.tenants[0].targets ??= []
  f.config.tenants[0].targets.push(target, { ...target, ref: 'provider-b' })
  return { calls, state, target }
}

export function businessPermissions(f) {
  const allow = (prefix, names) => names.split(' ').map((name) => prefix + '.' + name)
  const admin = f.config.tenants[0].members.find((user) => user.actor === 'admin')
  admin.permissions = [
    ...new Set([
      ...admin.permissions,
      ...allow('connections', 'list register rotate grant revoke disable impact'),
      ...allow('models', 'list draft check probe publish enable setDefault disable impact use'),
    ]),
  ]
}

export async function prepareModel(f, { publish = true } = {}) {
  await f.ok(connectionsPath + 'register', {
    requestId: 'register',
    expectedRevision: 0,
    id: 'inference',
    ref: 'provider-a',
  })
  for (const purpose of ['probe', 'trial', 'chat', 'edit', 'quality']) {
    await f.ok(connectionsPath + 'grant', {
      requestId: 'grant-' + purpose,
      expectedRevision: 0,
      id: 'inference',
      version: 1,
      target: 'sales',
      purpose,
      expiresMs: Date.now() + 3600000,
    })
  }
  await f.ok(modelsPath + 'draft', modelDraft)
  if (publish) {
    const result = await f.ok(modelsPath + 'probe', probe)
    await f.ok(modelsPath + 'publish', { ...probe, requestId: 'pub', runId: result.runId })
    await f.ok(modelsPath + 'enable', { ...probe, requestId: 'enable' })
  }
}
