import { certificate } from '../../../../../tests/fixtures/loopback-tls.ts'
import { createHmac, randomBytes } from 'node:crypto'
import { Jobs } from '../../../src/modules/jobs/jobs.ts'
import { Runtime } from '../../../src/modules/runtime/runtime.ts'
import { deliveryState, tickTerminal } from '../../../src/modules/jobs/terminal-notices.ts'
import assert from 'node:assert/strict'
import { once } from 'node:events'
import { createServer } from 'node:https'
import type { AddressInfo } from 'node:net'
import test from 'node:test'
import { getCACertificates, setDefaultCACertificates } from 'node:tls'
import { notifyApi } from '../../../src/modules/inbox/notify.ts'
import { Store } from '../../../src/infrastructure/storage/store.ts'

test('ARCH-10 · HTTPS 终态提醒验签，接收后断线只核对原回执，撤回同意不再发送', async (t) => {
  const tls = certificate(t),
    before = getCACertificates('default'),
    env = process.env
  const key = randomBytes(32).toString('hex')
  const seen: unknown[] = []
  let failure: unknown
  const endpoint = createServer(tls, async (req, res) => {
    try {
      const parts: Buffer[] = []
      for await (const part of req) parts.push(part)
      assert.equal(req.method, 'POST')
      const raw = Buffer.concat(parts).toString()
      const at = req.headers['x-mira-time']
      assert.ok(Math.abs(Number(at) - Date.now()) < 5000)
      assert.equal(
        req.headers['x-mira-signature'],
        createHmac('sha256', key)
          .update(at + '.' + raw)
          .digest('hex'),
      )
      const body = JSON.parse(raw)
      seen.push(body)
      if (seen.length === 1) {
        assert.equal(req.headers['idempotency-key'], body.id)
        res.destroy()
        return
      }
      res
        .writeHead(200, { 'Content-Type': 'application/json' })
        .end(JSON.stringify({ id: body.id, accepted: true }))
    } catch (e) {
      failure = e
      res.destroy()
    }
  })
  const store = new Store(':memory:', () => [
    { id: 'local', provider: 'local', name: '测试', ready: true, context: 4096 },
  ])
  const jobs = new Jobs(new Runtime(store, async () => assert.fail('取消后不应执行')))
  t.after(async () => {
    try {
      await jobs.close()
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
  const owner = store.onboard().user,
    team = store.profile(owner).teams[0].id,
    user = store.onboard().user
  store.execute(user, {
    team,
    op: 'team.join',
    code: store.execute(owner, { team, op: 'invite', role: 'member' }),
  })
  const recipient = 'fixture-32'
  process.env = {
    MIRA_NOTICE_URL: 'https://127.0.0.1:' + (endpoint.address() as AddressInfo).port + '/notify',
    MIRA_NOTICE_KEY: key,
    MIRA_NOTICE_DIRECTORY: JSON.stringify([{ team, user, recipient }]),
    MIRA_NOTICE_TERMINAL: '1',
  }
  const consent = async (actor: string, op: string) =>
    notifyApi(store, actor, {
      team,
      op,
      stamp: (await notifyApi(store, actor, { op: 'list', team })).stamp,
      confirm: true,
    })
  await consent(owner, 'approve')
  await consent(user, 'optIn')
  const read = jobs.read.bind(jobs)
  const cancel = () => {
    const { id } = jobs.start(user, {
      team,
      op: 'send',
      agent: store.space(owner, team).team.agents[0].id,
      v: 1,
      text: '应当保密',
      approval: true,
    })
    jobs.update(user, { team, id, op: 'cancel' })
    return read(user, team, id)
  }
  const one = cancel(),
    now = Date.now()
  await Promise.all([tickTerminal(store, read, now), tickTerminal(store, read, now)])
  assert.ifError(failure)
  const initial = deliveryState(store, one)!
  assert.equal(initial.state, 'query')
  await tickTerminal(store, read, now + 14999)
  assert.equal(seen.length, 1)
  await tickTerminal(store, read, now + 15001)
  assert.ifError(failure)
  assert.equal(deliveryState(store, one)?.state, 'done')
  const two = cancel()
  await consent(user, 'optOut')
  await tickTerminal(store, read, now + 70000)
  assert.equal(deliveryState(store, two)?.state, 'blocked')
  assert.deepEqual(seen, [
    { id: initial.id, recipient, template: 'mira.terminal', status: 'cancelled' },
    { id: initial.id, recipient, template: 'mira.terminal.lookup' },
  ])
})
