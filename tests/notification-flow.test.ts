import assert from 'node:assert/strict'
import { execFileSync } from 'node:child_process'
import { once } from 'node:events'
import { mkdtempSync, readFileSync, readdirSync, rmSync, writeFileSync } from 'node:fs'
import { createServer } from 'node:https'
import type { AddressInfo } from 'node:net'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import test, { type TestContext } from 'node:test'
import { getCACertificates, setDefaultCACertificates } from 'node:tls'
import { application } from '../server/http.ts'
import { tickNotify } from '../server/notify.ts'
import { Store } from '../server/store.ts'
import type { InboxBoard } from '../shared/inbox.ts'
import type { NoticeBoard } from '../shared/notify.ts'
import { emptyConfig, type State } from '../shared/types.ts'

// The channel requires HTTPS even on loopback. Trust only this test's in-memory certificate.
function certificate(t: TestContext) {
  const dir = mkdtempSync(join(tmpdir(), 'mira-notice-'))
  t.diagnostic('本机提醒接收端临时目录 ' + dir)
  try {
    writeFileSync(
      join(dir, 'cert.cnf'),
      '[req]\nprompt=no\ndistinguished_name=dn\nx509_extensions=ext\n[dn]\nCN=localhost\n[ext]\nsubjectAltName=IP:127.0.0.1\n',
    )
    const cert = execFileSync(
      'openssl',
      [
        'req',
        '-x509',
        '-newkey',
        'rsa:2048',
        '-nodes',
        '-days',
        '1',
        '-config',
        'cert.cnf',
        '-keyout',
        'server.key',
      ],
      { cwd: dir, stdio: ['ignore', 'pipe', 'ignore'], encoding: 'utf8' },
    )
    return { cert, key: readFileSync(join(dir, 'server.key')) }
  } finally {
    assert.ok(readdirSync(dir).every((file) => ['cert.cnf', 'server.key'].includes(file)))
    rmSync(dir, { recursive: true })
  }
}

test('产品 10 · HTTP 审核超时转交，本机 HTTPS 提醒失败可查、并发重试只投递一次', async (t) => {
  const tls = certificate(t)
  const before = getCACertificates('default')
  const env = process.env
  const received: unknown[] = []
  const endpoint = createServer(tls, async (req, res) => {
    let raw = ''
    for await (const part of req) raw += part
    const body = JSON.parse(raw)
    received.push({
      method: req.method,
      path: req.url,
      authorized: req.headers.authorization === 'Bearer test-notification-key',
      key: req.headers['idempotency-key'],
      body,
    })
    if (received.length <= 2) return res.writeHead(429).end('渠道内部故障示记')
    res.writeHead(200, { 'Content-Type': 'application/json' })
    res.end(JSON.stringify({ id: body.id, accepted: true }))
  })
  const store = new Store(':memory:', () => [
    { id: 'local', name: '隔离模型', provider: 'local', context: 8192, ready: true },
  ])
  const service = application(store, {
    generate: async () => {
      throw Error('审核提醒不应调用模型')
    },
  })
  t.after(async () => {
    try {
      await service.closeWorker()
      await service[Symbol.asyncDispose]()
      await endpoint[Symbol.asyncDispose]()
    } finally {
      store.db.close()
      process.env = env
      setDefaultCACertificates(before)
    }
  })
  setDefaultCACertificates([tls.cert])
  endpoint.listen(0, '127.0.0.1')
  await once(endpoint, 'listening')
  process.env = {
    MIRA_NOTICE_URL: 'https://127.0.0.1:' + (endpoint.address() as AddressInfo).port + '/remind',
    MIRA_NOTICE_KEY: 'test-notification-key',
  }
  service.listen(0, '127.0.0.1')
  await once(service, 'listening')
  const origin = 'http://127.0.0.1:' + (service.address() as AddressInfo).port
  const post = async (route: string, data: unknown, cookie = '') =>
    fetch(origin + '/api/' + route, {
      method: 'POST',
      headers: { Origin: origin, Cookie: cookie, 'Content-Type': 'application/json' },
      body: JSON.stringify(data),
    })
  async function start() {
    const res = await post('start', {})
    assert.equal(res.status, 200)
    const state = (await res.json()) as State
    return { cookie: res.headers.get('set-cookie')!.split(';')[0], id: state.me.id, team: state.team.id }
  }
  const owner = await start(),
    prior = await start(),
    next = await start()
  const team = owner.team
  async function call(who: typeof owner, route: string, op: string, fields = {}, expected = 200) {
    const res = await post(route, { team, op, ...fields }, who.cookie)
    const value = await res.json()
    assert.equal(res.status, expected, value.message)
    return value
  }
  const inbox = (who: typeof owner): Promise<InboxBoard> => call(who, 'inbox', 'list')
  const notices = (who: typeof owner): Promise<NoticeBoard> => call(who, 'notify', 'list')
  const state = (who: typeof owner): Promise<State> => call(who, 'state', 'list')
  const enable = async (who: typeof owner, op: string) =>
    call(who, 'notify', op, { stamp: (await notices(who)).stamp, confirm: true })
  const reviewers = [prior, next]
  process.env.MIRA_NOTICE_DIRECTORY = JSON.stringify(
    reviewers.map(({ id }, i) => ({ team, user: id, recipient: 'reviewer-' + i })),
  )
  await call(prior, 'notify', 'list', {}, 403)
  await enable(owner, 'approve')
  for (const reviewer of reviewers) {
    const { result: code } = await call(owner, 'action', 'invite', { role: 'publisher' })
    await call(reviewer, 'action', 'team.join', { code })
    await enable(reviewer, 'optIn')
  }
  const { result: agent } = await call(owner, 'action', 'agent.save', {
    config: { ...emptyConfig('local'), name: '审批助手', prompt: '核对库存' },
  })
  const request = { id: agent, rev: 1, audience: 'team', note: '私有申请示记', reviewer: prior.id }
  const { result: review } = await call(owner, 'action', 'agent.review', request)
  await call(owner, 'action', 'agent.review', request, 400)
  await tickNotify(store)
  const original = await inbox(prior)
  assert.equal(original.items.length, 1)
  const [item] = original.items
  assert.ok(item.due && item.owner && item.action)
  const first = await notices(prior)
  const [old] = first.recent
  assert.equal(old.status, 'failed')
  assert.ok(old.canRetry)
  assert.deepEqual((await notices(next)).recent, [])
  assert.deepEqual(await call(prior, 'inbox', 'count'), { unread: 1, pending: 1, overdue: 0 })

  // Run the regular deadline scan at expiry without relying on a wall-clock sleep.
  store.reviewDeadlines(item.due + 1)
  await tickNotify(store)
  assert.equal((await inbox(prior)).pending, 0)
  assert.equal((await notices(prior)).recent[0].canRetry, false)
  await call(prior, 'inbox', 'open', { id: item.id }, 403)
  await call(prior, 'notify', 'retry', { id: old.id, stamp: first.stamp }, 403)
  const current = await inbox(next)
  assert.equal(current.items.length, 1)
  assert.match(current.items[0].title, /超时/)
  assert.deepEqual(await call(next, 'inbox', 'count'), { unread: 1, pending: 1, overdue: 0 })
  const failed = await notices(next)
  const [entry] = failed.recent
  assert.equal(entry.status, 'failed')
  assert.ok(entry.canRetry)
  assert.equal(entry.attempts, 1)
  assert.notEqual(entry.id, old.id)
  assert.doesNotMatch(JSON.stringify([first, failed, current]), /示记|test-notification-key/)
  await call(prior, 'notify', 'retry', { id: entry.id, stamp: first.stamp }, 403)
  await call(owner, 'action', 'member.update', { id: prior.id, role: 'member' })
  assert.deepEqual((await notices(prior)).recent, [])
  assert.deepEqual((await state(prior)).team.reviews, [])
  const denied = await call(prior, 'inbox', 'open', { id: item.id }, 403)
  assert.deepEqual(Object.keys(denied), ['message'])
  assert.doesNotMatch(denied.message, /示记|审批助手/)
  assert.equal((await state(next)).badge?.reviews, 1)
  const retry = () => post('notify', { op: 'retry', team, id: entry.id, stamp: failed.stamp }, next.cookie)
  const responses = await Promise.all([retry(), retry()])
  assert.deepEqual(responses.map((r) => r.status).sort(), [200, 409])
  await Promise.all(responses.map((r) => r.body?.cancel()))
  const [confirmed] = (await notices(next)).recent
  assert.equal(confirmed.id, entry.id)
  assert.equal(confirmed.attempts, 2)
  assert.equal(confirmed.status, 'done')
  assert.equal(confirmed.canRetry, false)
  assert.deepEqual((await inbox(next)).items, current.items)
  const id = current.items[0].id
  assert.deepEqual(await call(next, 'inbox', 'open', { id }), {
    path: 'reviews/' + review,
    pending: 1,
    unread: 0,
    overdue: 0,
  })
  await call(next, 'action', 'review.decide', { id: review, status: 'rejected', reason: '补充试跑' })
  const closed = await state(next)
  assert.equal(closed.badge?.reviews, 0)
  assert.equal(closed.team.reviews?.find((r) => r.id === review)?.status, 'rejected')
  assert.equal((await inbox(next)).items[0].status, 'done')
  assert.deepEqual(await call(next, 'inbox', 'count'), { unread: 0, pending: 0, overdue: 0 })
  await call(next, 'inbox', 'open', { id }, 403)
  await tickNotify(store)
  const delivery = (id: string, recipient: string) => ({
    method: 'POST',
    path: '/remind',
    authorized: true,
    key: id,
    body: { id, recipient, template: 'mira.inbox' },
  })
  assert.deepEqual(received, [
    delivery(old.id, 'reviewer-0'),
    delivery(entry.id, 'reviewer-1'),
    delivery(entry.id, 'reviewer-1'),
  ])
})
