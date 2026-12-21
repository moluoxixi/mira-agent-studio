import test, { type TestContext } from 'node:test'
import assert from 'node:assert/strict'
import { once } from 'node:events'
import { readFile } from 'node:fs/promises'
import type { AddressInfo } from 'node:net'
import { request } from 'node:http'
import { setTimeout as delay } from 'node:timers/promises'
import { application } from '../../../src/bootstrap/http.ts'
import type { Options, RequestLog } from '../../../src/http/types.ts'
import { Store } from '../../../src/infrastructure/storage/store.ts'
import { messageRequest } from '../../../src/protocols/a2a.ts'
import { emptyConfig } from '@mira/domain/types'

function latch() {
  let resolve!: () => void
  const promise = new Promise<void>((done) => {
    resolve = done
  })
  return { resolve, promise }
}

async function fixture(t: TestContext, opts: Options = {}) {
  const store = new Store(':memory:', () => [
    { id: 'local', name: 'fixture', provider: 'local', context: 8192, ready: true },
  ])
  const actor = store.onboard(),
    team = store.profile(actor.user).teams[1].id
  const id = store.execute(actor.user, {
    team,
    op: 'agent.save',
    config: { ...emptyConfig('local'), name: '测试', prompt: '流式联验' },
  }) as string
  store.execute(actor.user, { team, op: 'agent.publish', id, rev: 1, audience: 'team', note: '' })
  const server = await application(store, {
    generate: async (g) => {
      g.emit('答复')
      return { text: '答复', tokens: 1 }
    },
    ...opts,
  })
  server.listen(0, '127.0.0.1')
  await once(server, 'listening')
  const base = 'http://127.0.0.1:' + (server.address() as AddressInfo).port
  t.after(async () => {
    server.closeAllConnections()
    await server.dispose()
    store.db.close()
  })
  const send = (
    path: string,
    value: object = {},
    headers: Record<string, string> = {},
    signal?: AbortSignal,
  ) =>
    fetch(base + '/api/' + path, {
      method: 'POST',
      headers: {
        Origin: base,
        'Content-Type': 'application/json',
        Cookie: 'mira_session=' + actor.token,
        ...headers,
      },
      body: JSON.stringify({ team, ...value }),
      signal,
    })
  return { server, base, actor, team, store, id, send, run: { id, mode: 'live', text: '试跑', rev: 1 } }
}

test('NestJS + Fastify 公共入口核验登录、请求上限、主机与请求编号，日志只包含模板和耗时', async (t) => {
  const logs: RequestLog[] = []
  const { send, base, team, id, actor } = await fixture(t, { log: (r) => logs.push(r) })
  const marker = 'private-parameter-1736'
  const res = await send('state?token=' + marker, { password: marker }, { 'X-Request-ID': marker })
  assert.equal(res.status, 200)
  const requestId = res.headers.get('x-request-id')
  assert.match(requestId || '', /^[\w-]{16}$/)
  assert.equal(res.headers.get('x-content-type-options'), 'nosniff')
  assert.equal(res.headers.get('cache-control'), 'no-store')
  assert.equal((await send('state', {}, { Cookie: '' })).status, 401)
  assert.equal((await send('state', { large: 'z'.repeat(1048576) })).status, 413)
  assert.equal((await send('billing', {}, { 'Sec-Fetch-Site': 'cross-site' })).status, 403)
  assert.equal((await send('files/upload', {}, { Cookie: '' })).status, 401)
  assert.equal(
    (await send('files/upload', {}, { 'Content-Type': 'application/octet-stream', 'X-Mira-Team': team }))
      .status,
    409,
  )
  assert.equal(
    (await send('a2a/' + team + '/' + id, { jsonrpc: '2.0', method: 'ListTasks', id: 1 })).status,
    200,
  )
  assert.equal(
    (
      await fetch(base + '/api/architecture/', {
        method: 'HEAD',
        headers: { Cookie: 'mira_session=' + actor.token },
      })
    ).status,
    405,
  )
  await delay(10)
  assert.equal(logs.find((r) => r.requestId === requestId)?.route, '/api/state')
  assert.ok(logs.some((r) => r.route.startsWith('/api/a2a/:team')))
  assert.equal(logs.length, new Set(logs.map((r) => r.requestId)).size)
  for (const value of [marker, team, actor.token, actor.user, id])
    assert.ok(!JSON.stringify(logs).includes(value))
})

test('NestJS + Fastify 中心落盘失败时清除登录 Cookie，返回未确认状态', async (t) => {
  const { send, store } = await fixture(t)
  store.control = {
    assertOnline() {},
    info: () => ({ objects: false }),
    flush: async () => {
      throw Error('private info')
    },
  } as unknown as Store['control']
  try {
    const response = await send('start', {}, { Cookie: '' })
    assert.equal(response.status, 503)
    assert.equal(response.headers.get('set-cookie'), null)
    assert.deepEqual(await response.json(), { message: '中心存储不可用，操作未确认。请联系部署管理员。' })
  } finally {
    store.control = undefined
  }
})

test('登录和注册独立限流，其他来源可登录，默认拒用客户端伪造的代理头', async (t) => {
  const { send } = await fixture(t)
  for (let i = 0; i < 12; i++)
    assert.equal((await send('login', {}, { Cookie: '', 'X-Real-IP': '192.0.2.' + i })).status, 400)
  const blocked = await send('login', {}, { Cookie: '' })
  assert.equal(blocked.status, 429)
  assert.equal(blocked.headers.get('retry-after'), '60')
  assert.notEqual((await send('register', {}, { Cookie: '' })).status, 429)
  const origin = 'https://mira.example.test'
  const { base, store, actor } = await fixture(t, { origin })
  const before = process.env.MIRA_TRUST_PROXY_IP
  process.env.MIRA_TRUST_PROXY_IP = '1'
  t.after(() => {
    if (before === undefined) delete process.env.MIRA_TRUST_PROXY_IP
    else process.env.MIRA_TRUST_PROXY_IP = before
  })
  const account = { login: 'account', password: 'test-only-password' }
  await store.editAccount(actor.user, { op: 'profile', name: '成员', ...account })
  const login = (ip: string, params: object = {}) =>
    new Promise<{ status?: number; cookie?: string }>((resolve, reject) => {
      const req = request(
        base + '/api/login',
        {
          method: 'POST',
          headers: {
            Host: new URL(origin).host,
            Origin: origin,
            'Content-Type': 'application/json',
            'X-Real-IP': ip,
          },
        },
        (res) => {
          res.resume()
          res.once('end', () => resolve({ status: res.statusCode, cookie: res.headers['set-cookie']?.[0] }))
        },
      )
      req.once('error', reject)
      req.end(JSON.stringify(params))
    })
  assert.equal((await login('invalid')).status, 403)
  for (let i = 0; i < 12; i++) assert.equal((await login('192.0.2.1')).status, 400)
  assert.equal((await login('192.0.2.1', account)).status, 429)
  const success = await login('192.0.2.2', account)
  assert.equal(success.status, 200)
  assert.match(success.cookie || '', /^__Host-mira_session=.*; Secure;/)
  assert.equal(store.db.prepare('SELECT count(*) n FROM billingCalls').get()?.n, 0)
})

test(
  '过载只拒绝新任务，既有 NDJSON 继续输出，查询和取消可用，压力解除后重新接单',
  { timeout: 12000 },
  async (t) => {
    let busy = false
    const gate = latch()
    const { send, id, run, store, team } = await fixture(t, {
      busy: () => busy,
      generate: async (g) => {
        g.emit('首段')
        await gate.promise
        g.emit('尾段')
        return { text: '首段尾段', tokens: 2 }
      },
    })
    const task = { op: 'send', agent: id, v: 1, text: '定时', due: Date.now() + 600000, nonce: 'deferred' }
    const scheduled = await (await send('jobs', task)).json()
    const response = await send('run', run)
    assert.match(response.headers.get('content-type') || '', /ndjson/)
    assert.equal(response.headers.get('x-accel-buffering'), 'no')
    const reader = response.body!.pipeThrough(new TextDecoderStream()).getReader()
    let events = ''
    while (!events.includes('首段')) events += (await reader.read()).value
    busy = true
    try {
      const calls = () => store.db.prepare('SELECT COUNT(*) AS n FROM billingCalls').get()!.n
      const before = calls()
      for (const [key, body] of [
        ['run', run],
        ['jobs', { ...task, nonce: 'second' }],
        ['a2a/' + team + '/' + id, { method: 'SendMessage' }],
      ] as const) {
        const r = await send(key, body)
        assert.equal(r.status, 503)
        assert.equal(r.headers.get('retry-after'), '5')
      }
      assert.equal(calls(), before)
      assert.equal((await send('jobs', { op: 'list' })).status, 200)
      assert.equal((await send('jobs', { op: 'cancel', id: scheduled.id })).status, 200)
    } finally {
      gate.resolve()
    }
    for (;;) {
      const next = await reader.read()
      if (next.done) break
      events += next.value
    }
    assert.match(events, /尾段/)
    assert.equal(JSON.parse(events.trim().split('\n').at(-1)!).type, 'done')
    busy = false
    assert.match(await (await send('run', run)).text(), /"type":"done"/)
  },
)

test('关闭 NDJSON 连接会取消正在生成的运行并结清占用', { timeout: 10000 }, async (t) => {
  const started = latch()
  const stopped = latch()
  const { send, run, store, team } = await fixture(t, {
    generate: async (g) => {
      started.resolve()
      try {
        await delay(6000, undefined, { signal: g.signal })
      } finally {
        if (g.signal.aborted) stopped.resolve()
      }
      return { text: '不会交付', tokens: 1 }
    },
  })
  const abort = new AbortController()
  const res = await send('run', run, {}, abort.signal)
  await started.promise
  const reader = res.body!.getReader()
  assert.match(new TextDecoder().decode((await reader.read()).value), /"type":"start"/)
  abort.abort()
  await stopped.promise
  for (let i = 0; i < 80 && store.runs(team)[0].status === 'running'; i++) await delay(10)
  assert.equal(store.runs(team)[0].status, 'cancelled')
  assert.equal(store.runs(team)[0].reservedTokens, undefined)
})

test('A2A SSE 断开后可重订阅，原消息编号只运行并计量一次', { timeout: 12000 }, async (t) => {
  const { team, id, store, send } = await fixture(t)
  const path = 'a2a/' + team + '/' + id
  const params = messageRequest('请交办')
  const packet = { method: 'SendStreamingMessage', id: 1, jsonrpc: '2.0', params }
  const start = await send(path, packet)
  assert.match(start.headers.get('content-type') || '', /event-stream/)
  const stream = start.body!.pipeThrough(new TextDecoderStream()).getReader()
  let body = ''
  while (!body.includes('\n\n')) body += (await stream.read()).value
  const initial = JSON.parse(body.split('\n')[0].slice(6))
  const key = initial.result.task.id
  await stream.cancel()
  const resumed = await send(path, { ...packet, method: 'SubscribeToTask', params: { id: key } })
  const reply = await resumed.text()
  if (resumed.headers.get('content-type')?.includes('event-stream'))
    assert.match(reply, /TASK_STATE_COMPLETED/)
  else assert.equal(JSON.parse(reply).error.code, -32004)
  const repeated = await (await send(path, { ...packet, method: 'SendMessage' })).json()
  assert.equal(repeated.result.task.id, key)
  assert.equal(store.runs(team).length, 1)
  assert.equal(store.db.prepare('SELECT COUNT(*) AS n FROM billingCalls').get()?.n, 1)
})

test('运行巡检只向部署管理员返回汇总，历史回执和过期租约单独统计', async (t) => {
  const { store, send, team } = await fixture(t)
  const member = store.onboard()
  const id = 'opaque-job-id'
  store.db
    .prepare('INSERT INTO operations VALUES(?,?,?,?,?,?)')
    .run(
      'opaque-op',
      team,
      id,
      Date.now(),
      'unpublished',
      JSON.stringify({ state: 'unknown', note: '私密业务' }),
    )
  store.db
    .prepare('INSERT INTO jobs VALUES(?,?,?,?,?,?,?,?)')
    .run(id, team, member.user, 'none', 'running', 0, Date.now(), JSON.stringify({ attempt: 1 }))
  const response = await send('platform', { op: 'list' })
  assert.equal(response.status, 200)
  const report = (await response.json()).review
  assert.equal(report.receipts, 1)
  assert.equal(report.expired, 1)
  assert.equal(report.waiting, 0)
  assert.doesNotMatch(JSON.stringify(report), /unpublished|opaque|私密业务/)
  assert.equal(
    (await send('platform', { op: 'list' }, { Cookie: 'mira_session=' + member.token })).status,
    403,
  )
})

test('两个 Nest 应用独立注入各自的存储与服务，关闭一端不影响另一端', async (t) => {
  const first = await fixture(t)
  const second = await fixture(t)
  assert.equal((await second.send('state', {}, { Cookie: 'mira_session=' + first.actor.token })).status, 401)
  const list = () => second.send('jobs', { op: 'list' })
  const task = await first.send('jobs', {
    op: 'send',
    agent: first.id,
    v: 1,
    text: '隔离任务',
    due: Date.now() + 600000,
    nonce: 'one',
  })
  assert.equal(task.status, 200)
  const { id } = await task.json()
  const live = await fetch(first.base + '/api/jobs/' + first.team + '/' + id + '/events', {
    headers: { Cookie: 'mira_session=' + first.actor.token, Accept: 'text/event-stream' },
    signal: AbortSignal.timeout(5000),
  })
  assert.equal(live.status, 200)
  const stream = live.text()
  await Promise.all([first.server.dispose(), first.server.dispose()])
  assert.equal(first.server.listening, false)
  assert.match(await stream, /event: /)
  const response = await list()
  assert.equal(response.status, 200)
  assert.deepEqual((await response.json()).jobs, [])
})

test('关闭 Nest 应用会通知仍在推理的直连请求，结清预留后才返回', { timeout: 7000 }, async (t) => {
  const started = latch()
  let cancelled = false
  const { server, send, run, store, team } = await fixture(t, {
    generate: async (g) => {
      started.resolve()
      try {
        await delay(3000, undefined, { signal: g.signal })
      } finally {
        cancelled = g.signal.aborted
      }
      return { text: '超过停机等待时间', tokens: 1 }
    },
  })
  const response = await send('run', run)
  const received = response.text()
  await started.promise
  await server.dispose()
  await received
  assert.ok(cancelled)
  assert.equal(store.runs(team)[0].status, 'cancelled')
  assert.equal(store.runs(team)[0].reservedTokens, undefined)
})

test('开发模式通过 Vite 处理页面和脚本，未知 API 仍按 JSON 返回错误', async (t) => {
  const calls: string[] = []
  const { base, send } = await fixture(t, {
    dev(req, res) {
      calls.push(req.url!)
      res.setHeader('Content-Type', 'text/javascript')
      res.end('export default true')
    },
  })
  const path = '/src/main.ts?t=1'
  const response = await fetch(base + path)
  assert.equal(response.status, 200)
  assert.match(response.headers.get('x-request-id') || '', /^[\w-]{16}$/)
  assert.equal(await response.text(), 'export default true')
  const missing = await send('missing')
  assert.equal(missing.status, 404)
  assert.deepEqual(await missing.json(), { message: '未找到接口' })
  assert.deepEqual(calls, [path])
})

test('PDF 中文映射按服务端声明的依赖读取，缺失映射不回退到页面', async (t) => {
  const { base } = await fixture(t)
  const name = 'Adobe-GB1-0.bcmap'
  const expected = await readFile(new URL('cmaps/' + name, import.meta.resolve('pdfjs-dist/package.json')))
  const result = await fetch(base + '/pdf-cmaps/' + name)
  assert.equal(result.status, 200)
  assert.equal(result.headers.get('content-type'), 'application/octet-stream')
  assert.deepEqual(Buffer.from(await result.arrayBuffer()), expected)
  assert.equal((await fetch(base + '/pdf-cmaps/unknown-map.bcmap')).status, 404)
})

test('实际 RSS 达到上限时拒绝新提交，不留排队任务，查询仍可使用', async (t) => {
  const saved = process.env.MIRA_MAX_RSS_MB
  process.env.MIRA_MAX_RSS_MB = '1'
  try {
    const { send, id, store } = await fixture(t)
    const before = store.db.prepare('SELECT count(*) AS n FROM jobs').get()!.n
    const reply = await send('jobs', { op: 'send', agent: id, v: 1, text: '核对货架', nonce: 'rss-limit' })
    assert.equal(reply.status, 503)
    assert.equal(reply.headers.get('retry-after'), '5')
    assert.equal((await send('jobs', { op: 'list' })).status, 200)
    assert.equal(store.db.prepare('SELECT count(*) AS n FROM jobs').get()!.n, before)
  } finally {
    if (saved === undefined) delete process.env.MIRA_MAX_RSS_MB
    else process.env.MIRA_MAX_RSS_MB = saved
  }
})
