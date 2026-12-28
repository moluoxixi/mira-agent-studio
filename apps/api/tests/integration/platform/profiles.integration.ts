import { test } from 'node:test'
import assert from 'node:assert/strict'
import { createServer } from 'node:http'
import { once } from 'node:events'
import type { Member } from '@mira/contracts/identity'
import type { Run } from '@mira/domain/types'
import { permitted } from '../../../src/modules/identity/access.ts'
import { makeRunner } from '@mira/runner/controller'
import { telemetry, span, spanKey, traceKey } from '../../../src/infrastructure/telemetry/telemetry.ts'
import { Envelope } from '../../../src/infrastructure/objects/objects.ts'
import { openStorage, openQueue } from '../../../src/infrastructure/storage/storage.ts'
import { loadSecrets } from '../../../src/infrastructure/config/secrets.ts'
import { randomBytes } from 'node:crypto'
import { uid } from '../../../src/domain/core.ts'
import { Store } from '../../../src/infrastructure/storage/store.ts'
import { Runtime } from '../../../src/modules/runtime/runtime.ts'

test('Casbin 同时检查角色、团队、可见范围和动作，部署者身份不能替代团队授权', () => {
  for (const [role, index] of (['member', 'editor', 'publisher', 'owner'] as const).map(
    (r, i) => [r, i] as const,
  )) {
    const m = { role } as Member
    for (const [resource, action, level] of [
      ['agent', 'run', 0],
      ['agent', 'draft', 1],
      ['workspace', 'edit', 1],
      ['agent', 'publish', 2],
      ['job', 'approve', 2],
      ['workspace', 'administer', 3],
      ['connector', 'manage', 3],
    ] as const) {
      assert.equal(permitted(m, 'A', resource, action), index >= level)
      assert.ok(!permitted(m, 'A', resource, action, true, 'B'))
      assert.ok(!permitted(m, 'A', resource, action, false, 'A'))
    }
    assert.ok(!permitted(m, 'A', 'connector', 'run'))
  }
})

test('团队入口禁用无隔离模式，残缺的中心存储、遥测和密钥设置不能被静默忽略', async () => {
  const old = { ...process.env }
  try {
    delete process.env.MIRA_ORIGIN
    delete process.env.MIRA_REQUIRE_LOGIN
    assert.equal(makeRunner('.', 'text'), undefined)
    process.env.MIRA_REQUIRE_LOGIN = '1'
    assert.throws(() => makeRunner('.', 'text'), /隔离/)
    process.env.MIRA_ORIGIN = 'https://example.test'
    delete process.env.MIRA_REQUIRE_LOGIN
    assert.throws(() => makeRunner('.', 'text'), /隔离/)
    assert.throws(() => makeRunner('.', 'other'), /未知/)
    const store = new Store(':memory:')
    try {
      assert.throws(() => new Runtime(store, undefined, undefined, 3600000), /超时/)
    } finally {
      store.db.close()
    }
    process.env.MIRA_S3_BUCKET = 'example'
    delete process.env.MIRA_PG_HOST
    await assert.rejects(openStorage('.'), /PostgreSQL/)
    for (const key of Object.keys(process.env)) if (key.startsWith('MIRA_REDIS_')) delete process.env[key]
    assert.equal(await openQueue(), undefined)
    process.env.MIRA_REDIS_PORT = '999999'
    await assert.rejects(openQueue(), /Redis/)
    assert.throws(() => telemetry({ MIRA_OTLP_TOKEN: 'missing-url' }), /地址/)
    assert.throws(() => telemetry({ MIRA_LANGFUSE_PUBLIC: 'missing-secret' }), /公私钥/)
    assert.throws(() => telemetry({ MIRA_OTLP_URL: 'http://example.test/collect' }), /HTTPS/)
    await assert.rejects(loadSecrets({ MIRA_BAO_TOKEN: 'missing-url' }), /OpenBao/)
  } finally {
    for (const k of Object.keys(process.env)) if (!(k in old)) delete process.env[k]
    Object.assign(process.env, old)
  }
})
test('存储加密同时绑定安装标识和记录，密钥丢失、替换或文件损坏会被拒绝', () => {
  const key = randomBytes(32),
    one = new Envelope(key, 'one'),
    two = new Envelope(key, 'two')
  const secret = uid(),
    bytes = one.seal('documents/7', secret)
  assert.equal(one.open('documents/7', bytes), secret)
  assert.throws(() => one.open('documents/8', bytes))
  assert.throws(() => two.open('documents/7', bytes))
  assert.throws(() => new Envelope(randomBytes(16), 'x'))
  bytes[bytes.length - 1] ^= 1
  assert.throws(() => one.open('documents/7', bytes))
})
test('OTLP 仅发送允许的运行指标，收集端故障可见且不会影响团队任务', async (t) => {
  let body = '',
    headers = ''
  const srv = createServer(async (req, res) => {
    headers = req.headers.authorization || ''
    for await (const chunk of req) body += chunk
    res.writeHead(503).end()
  })
  srv.listen(0, '127.0.0.1')
  await once(srv, 'listening')
  t.after(() => srv.close())
  const port = (srv.address() as { port: number }).port
  const key = uid(),
    secret = uid(),
    team = uid()
  const report = telemetry({
    MIRA_OTLP_URL: 'http://127.0.0.1:' + port + '/v1/traces',
    MIRA_OTLP_TOKEN: key,
  })!
  const run: Run = {
    id: uid(),
    trace: uid(),
    parent: uid(),
    agent: secret,
    user: uid(),
    agentId: uid(),
    model: secret,
    modelId: uid(),
    by: secret,
    rev: 1,
    v: 1,
    at: Date.now(),
    ms: 45,
    tokens: 12,
    error: secret,
    status: 'error',
    skills: [secret],
    mcp: [secret],
    steps: [{ label: secret, ms: 4 }],
  }
  report.record(team, run)
  await report.close()
  const data = JSON.parse(body).resourceSpans[0].scopeSpans[0].spans[0]
  assert.deepEqual(data, span(team, run))
  assert.equal(data.parentSpanId, spanKey(run.parent!))
  assert.equal(data.traceId, traceKey(run.trace!))
  assert.equal(headers, 'Bearer ' + key)
  for (const word of [secret, key, team, run.user, run.agentId, run.modelId!]) assert.ok(!body.includes(word))
  assert.deepEqual(report.info(), { mode: 'otlp', sent: 0, dropped: 1, online: false })
})
