import test from 'node:test'
import assert from 'node:assert/strict'
import { once } from 'node:events'
import type { AddressInfo } from 'node:net'
import { createServer } from 'node:http'
import { mkdtempSync, rmSync, readdirSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { Store } from '../../../src/infrastructure/storage/store.ts'
import { application } from '../../../src/bootstrap/http.ts'
import { type State, emptyConfig } from '@mira/domain/types'

test('HTTP 从空白团队到发布、邀请、试用、回滚、撤权与重开数据库', async (t) => {
  const dir = mkdtempSync(join(tmpdir(), 'mira-http-'))
  const path = join(dir, 'test.sqlite')
  const providers = () => [
    { id: 'local', name: 'fixture', provider: 'local' as const, context: 8192, ready: true },
  ]
  const db = new Store(path, providers)
  const server = await application(db, {
    generate: async (g) => {
      const answer = g.system.includes('第二版规则') ? '新配置' : '首版回答'
      g.emit(answer)
      return { text: answer, tokens: 42 }
    },
  })
  server.listen(0, '127.0.0.1')
  await once(server, 'listening')
  const base = 'http://127.0.0.1:' + (server.address() as AddressInfo).port
  let closed = false
  async function shutdown() {
    await server.dispose()
    db.db.close()
    closed = true
  }
  t.after(async () => {
    if (!closed) await shutdown()
    assert.ok(readdirSync(dir).every((name) => /^test\.sqlite(-wal|-shm)?$/.test(name)))
    rmSync(dir, { recursive: true })
  })
  const request = (path: string, body: unknown = {}, session = '', origin = base) =>
    fetch(base + '/api/' + path, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', Origin: origin, Cookie: session },
      body: JSON.stringify(body),
    })
  const data = async (path: string, body: unknown, cookie: string) => {
    const r = await request(path, body, cookie)
    const out = await r.json()
    assert.equal(r.status, 200, JSON.stringify(out.message))
    return out
  }
  const onboard = async () => {
    const r = await request('start')
    const cookie = r.headers.get('set-cookie')!
    assert.match(cookie, /HttpOnly/)
    return { cookie: cookie.split(';')[0], profile: (await r.json()) as State }
  }
  const owner = await onboard(),
    other = await onboard()
  await t.test('部署管理员可分卷浏览技术与交互设计，旧报告和编制文件不对外服务', async () => {
    const diagram = (file = '', cookie = owner.cookie) =>
      fetch(base + '/api/architecture/' + file, { headers: { Cookie: cookie } })
    for (const file of [
      '',
      'index.html',
      '技术设计/index.html',
      '交互设计/index.html',
      '技术设计/Mira-技术设计.pdf',
      '交互设计/Mira-交互设计.pdf',
      '技术设计/00-项目全景/01-系统全景.svg',
      'acceptance.html',
    ]) {
      assert.equal((await diagram(file, '')).status, 403)
      assert.equal((await diagram(file, other.cookie)).status, 403)
    }
    for (const file of [
      '评审稿/企业接入对象关系.svg',
      'acceptance.json',
      'acceptance.html',
      'current/',
      'current/index.html',
      'current/mira-architecture.pdf',
      'current/README.md',
      'README.md',
      '技术设计/00-项目全景/README.md',
      '技术设计/00-项目全景/图源.json',
      '交互设计/00-交互全景/README.md',
      '技术设计/Mira-交互设计.pdf',
      '交互设计/Mira-技术设计.pdf',
      '技术设计%2F00-项目全景/01-系统全景.svg',
      '技术设计/00-项目全景%2F01-系统全景.svg',
      '编制/成册.py',
      'Mira-系统设计.pdf',
      '00-项目全景/01-系统全景.svg',
      '00-项目全景/README.md',
      '00-项目全景/01-系统全景.svg/other',
      '00-项目全景%2F01-系统全景.svg',
      'unknown.svg',
      '00-项目全景/99-无此图.svg',
    ])
      assert.equal((await diagram(file)).status, 404, file)
    // Fastify rejects invalid UTF-8 before a request reaches the design controller.
    assert.equal((await diagram('%FF')).status, 400)
    const book = await diagram()
    assert.equal(book.status, 200)
    assert.equal(book.headers.get('cache-control'), 'no-store')
    assert.match(book.headers.get('content-security-policy') || '', /default-src 'none'/)
    assert.match(book.headers.get('content-type') || '', /text\/html/)
    const html = await book.text()
    assert.doesNotMatch(html, /<script|验收报告|architecture\/current/i)
    assert.match(html, /href="\.\/技术设计\/index\.html#tech"/)
    assert.match(html, /href="\.\/技术设计\/00-项目全景\/01-系统全景\.svg"/)
    const files = new Set<string>()
    for (const volume of ['技术设计', '交互设计']) {
      const otherVolume = volume === '技术设计' ? '交互设计' : '技术设计'
      assert.ok(html.includes('href="./' + volume + '/index.html"'))
      const page = await diagram(volume + '/index.html')
      assert.equal(page.status, 200)
      assert.match(page.headers.get('content-type') || '', /text\/html/)
      const content = await page.text()
      assert.doesNotMatch(content, /<script|验收报告|architecture\/current/i)
      assert.ok(content.includes('<title>Mira ' + volume + '</title>'))
      assert.ok(content.includes('href="../' + otherVolume + '/index.html"'))
      assert.ok(content.includes('href="./Mira-' + volume + '.pdf"'))
      assert.equal(content.includes('id="tech"'), volume === '技术设计')
      for (const [, path] of content.matchAll(/href="\.\/([^"]+\.svg)"/g)) files.add(volume + '/' + path)
      const pdf = await diagram(volume + '/Mira-' + volume + '.pdf')
      assert.equal(pdf.status, 200)
      assert.equal(pdf.headers.get('content-type'), 'application/pdf')
      assert.equal(
        Buffer.from(await pdf.arrayBuffer())
          .subarray(0, 5)
          .toString(),
        '%PDF-',
      )
    }
    const dir = new URL('../../../../../docs/设计/', import.meta.url)
    const all = readdirSync(dir, { recursive: true, encoding: 'utf8' }).filter((f) =>
      /^(技术设计|交互设计)\/.+\.svg$/.test(f),
    )
    assert.deepEqual([...files].sort(), all.sort())
    assert.ok(files.size >= 59)
    for (const file of files) {
      assert.equal((await diagram(file, other.cookie)).status, 403)
      const page = await diagram(file)
      assert.equal(page.status, 200, file)
      assert.equal(page.headers.get('cache-control'), 'no-store')
      assert.equal(page.headers.get('content-type'), 'image/svg+xml')
      const svg = await page.text()
      assert.match(svg, /<svg /)
      assert.match(svg, /<title/)
      assert.doesNotMatch(svg, /<script|<foreignObject|onload=|javascript:/i)
      for (const link of svg.matchAll(/href="([^"]+)"/g))
        assert.ok(link[1].startsWith('#') || files.has(link[1]), file + ' → ' + link[1])
    }
    const info = await data('platform', { op: 'list' }, owner.cookie)
    assert.ok(!Object.hasOwn(info, 'report'))
  })
  const team = owner.profile.me.teams[1].id
  assert.notEqual(owner.profile.team.id, other.profile.team.id)
  assert.equal((await request('state', { team }, other.cookie)).status, 403)
  assert.equal(
    (await request('action', { op: 'team.update', team }, owner.cookie, 'http://localhost:9')).status,
    403,
  )
  assert.equal((await request('state', { team })).status, 401)
  const act = async (params: any) => (await data('action', { ...params, team }, owner.cookie)).result
  const config = { ...emptyConfig('local'), name: '测试', prompt: '初始规则' }
  const id = await act({ op: 'agent.save', config })
  const code = await act({ op: 'invite', role: 'member' })
  await data('action', { op: 'team.join', code }, other.cookie)
  assert.equal((await data('state', { team }, other.cookie)).team.agents.length, 0)
  await act({ op: 'agent.publish', id, rev: 1, note: '', audience: 'team' })
  const ask = async (rev: number, thread?: string) =>
    request('run', { id, team, mode: 'live', rev, text: '待办事项', thread }, other.cookie)
  async function answer(v: number) {
    const r = await ask(v)
    assert.match(r.headers.get('content-type')!, /ndjson/)
    const events = (await r.text())
      .trim()
      .split('\n')
      .map((s) => JSON.parse(s))
    assert.deepEqual(
      events.map((e) => e.type),
      ['start', 'context', 'text', 'done'],
    )
    return events.at(-1)
  }
  assert.equal((await answer(1)).text, '首版回答')
  await act({ op: 'agent.save', id, rev: 1, config: { ...config, prompt: '第二版规则' } })
  assert.equal((await answer(1)).text, '首版回答')
  await act({ op: 'agent.publish', id, rev: 2, audience: 'team', note: 'test' })
  assert.equal((await answer(2)).text, '新配置')
  await act({ op: 'agent.rollback', id, rev: 2, v: 1, audience: 'team', note: '' })
  const restored = await answer(3)
  assert.equal(restored.text, '首版回答')
  await act({ op: 'member.remove', id: other.profile.me.id })
  assert.equal((await ask(3, restored.thread)).status, 403)
  assert.equal((await ask(3)).status, 403)
  assert.equal((await data('state', { team }, owner.cookie)).runs.length, 4)
  await shutdown()
  const reopened = new Store(path, providers)
  const snapshot = reopened.state(owner.profile.me.id, team)
  assert.equal(snapshot.team.agents[0].releases.length, 3)
  assert.equal(snapshot.team.agents[0].live, 3)
  assert.equal(snapshot.audits[0].action, '移除成员')
  assert.equal(snapshot.runs.length, 4)
  reopened.db.close()
})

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

test('团队登录模式只接受指定来源，注册消耗一次邀请，撤权后的账号可重新受邀', async (t) => {
  const { request } = await import('node:http')
  const db = new Store(':memory:')
  const { user } = db.onboard()
  const team = db.profile(user).teams[0].id
  const origin = 'https://mira.example.test'
  const host = new URL(origin).host
  const app = await application(db, { origin })
  app.listen(0, '127.0.0.1')
  await once(app, 'listening')
  t.after(async () => {
    await app.dispose()
    db.db.close()
  })
  const port = (app.address() as AddressInfo).port
  // Simulate a proxy on loopback. No DNS resolution or external requests.
  type Reply = { status: number | undefined; cookie: string; body: any }
  const post = (route: string, body: unknown = {}, cookie = '', source = origin, hostname = host) =>
    new Promise<Reply>((resolve, reject) => {
      const requestBody = JSON.stringify(body)
      const req = request(
        {
          hostname: '127.0.0.1',
          port,
          path: '/api/' + route,
          method: 'POST',
          headers: { Host: hostname, Origin: source, Cookie: cookie, 'Content-Type': 'application/json' },
        },
        (resp) => {
          let payload = ''
          resp.setEncoding('utf8')
          resp.on('data', (chunk) => (payload += chunk))
          resp.on('end', () =>
            resolve({
              status: resp.statusCode,
              cookie: resp.headers['set-cookie']?.[0] || '',
              body: JSON.parse(payload),
            }),
          )
        },
      )
      req.on('error', reject)
      req.end(requestBody)
    })
  const r = await post('start')
  assert.deepEqual(r.body, { gate: 'login' })
  assert.equal(r.cookie, '')
  assert.equal((await post('start', {}, '', 'https://other.example.test')).status, 403)
  assert.equal((await post('start', {}, '', origin, 'localhost')).status, 403)
  assert.equal((await post('state', { team })).status, 401)
  const invite = () => db.execute(user, { op: 'invite', team, role: 'editor' })
  const code = invite()
  const profile = { login: 'qa-invited', name: '业务同事', password: 'test-password-only', code }
  const registration = await post('register', profile)
  assert.equal(registration.status, 200)
  assert.match(registration.cookie, /^__Host-mira_session=.+; HttpOnly; Path=\/; SameSite=Strict; Secure/)
  const { me, role, inviteOnly } = registration.body
  assert.equal(inviteOnly, true)
  assert.equal(role, 'editor')
  assert.equal(me.teams.length, 1)
  assert.equal(me.teams[0].id, team)
  assert.equal((await post('register', { ...profile, login: 'duplicate' })).status, 403)
  const cookie = registration.cookie.split(';')[0]
  assert.equal((await post('action', { op: 'invite', team, role: 'member' }, cookie)).status, 403)
  assert.equal((await post('state', { team }, cookie)).status, 200)
  db.execute(user, { op: 'member.remove', team, id: me.id })
  assert.equal((await post('state', { team }, cookie)).status, 403)
  assert.equal((await post('start', {}, cookie)).body.gate, 'join')
  assert.equal((await post('action', { op: 'team.join', code: invite() }, cookie)).status, 200)
  assert.equal((await post('state', { team }, cookie)).status, 200)
  assert.equal((await post('logout', {}, cookie)).status, 200)
  assert.equal((await post('start', {}, cookie)).body.gate, 'login')
  assert.equal((await post('login', profile)).body.me.id, me.id)
})
