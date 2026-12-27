import { stockBinding } from '../platform/db03-tool-samples.mjs'
import { test } from 'node:test'
import assert from 'node:assert/strict'
import { backends, authorizationProbe, workspace } from './workbench.mjs'
import { approve, lookup } from './stack.mjs'
import { basic, random } from './support.mjs'

async function confirmed(t, backend) {
  const session = await workspace(t, backend, { tools: [stockBinding('submit_outbound')] })
  const { b, s, login, prepareCall, ok } = session
  assert.equal((await b.go(await login())).status, 303)
  const ready = await prepareCall('submit_outbound', { ...lookup, quantity: 1 })
  const waiting = await ok('v1/enterprise/dispatch', ready)
  assert.equal(waiting.status, 'interaction_required')
  await approve(b, s, waiting.url)
  const command = { id: waiting.id, requestId: random(), expectedRevision: waiting.revision }
  return { ...session, command }
}

for (const backend of backends)
  for (const failure of ['revoked', 'lost']) {
    test(
      backend + ' AC81/82 最终回验已消费，网关提交前' + (failure === 'revoked' ? '收到撤权' : '回验响应丢失'),
      async (t) => {
        const { s, f, post, base, command } = await confirmed(t, backend)
        const db = authorizationProbe(t, f)
        const send = globalThis.fetch
        let fired = 0,
          ack
        t.mock.method(globalThis, 'fetch', async (url, init) => {
          const r = await send(url, init)
          if (url === base + '/api/gateway/dispatch-authorizations/consume' && !fired && r.ok) {
            fired++
            if (failure === 'lost') {
              await r.arrayBuffer()
              throw Error('lost dispatch authorization response')
            }
            const e = {
              tenant: s.cfg.tenant,
              issuer: s.issuer,
              audience: 'gateway',
              eventId: random(),
              sequence: 1,
              revision: 2,
              subject: 'operator',
              target: 'workbench',
              kind: 'revoke',
              occurredAt: Math.floor(Date.now() / 1000),
            }
            const result = await send(s.g + '/gateway/v1/authority/events', {
              method: 'POST',
              headers: {
                'content-type': 'application/json',
                authorization: basic('authority', s.cfg.eventsKey),
              },
              body: JSON.stringify(e),
            })
            ack = result.status
            await result.arrayBuffer()
          }
          return r
        })
        const response = await post('v1/enterprise/continue', command)
        assert.ok(
          response.status !== 200 || ['unknown', 'failed'].includes(response.data.status),
          JSON.stringify(response.data),
        )
        assert.ok(!response.body.includes('REQ-'))
        assert.equal(fired, 1)
        if (failure === 'revoked') assert.equal(ack, 200)
        assert.equal(db.prepare('SELECT count(*) n FROM m_outbox WHERE consumed_ms IS NOT NULL').get().n, 1)
        assert.equal(s.gdb.prepare('SELECT count(*) n FROM dispatches').get().n, 0)
        assert.equal(s.gdb.prepare('SELECT status FROM orders').get().status, 'unsent')
        const retry = await post('v1/enterprise/continue', command)
        assert.ok(retry.status !== 200 || ['unknown', 'failed'].includes(retry.data.status))
        assert.equal(s.count('dispatch'), 0)
        assert.equal(s.stock(), 120)
        assert.equal(fired, 1)
      },
    )
  }

for (const backend of backends) {
  for (const moment of ['before-consume', 'after-warehouse', 'late-permit']) {
    test(backend + ' AC42/49/81 撤权与交付边界 ' + moment, async (t) => {
      const { s, post, base, command } = await confirmed(t, backend)
      const { browser, eventually } = await import('./support.mjs')
      const changes = browser()
      const change = async (input) => {
        const page = await changes.go(s.issuer + '/admin')
        const csrf = page.body.match(/name="csrf" value="([^"]+)"/)[1]
        assert.equal((await changes.go(s.issuer + '/admin', { csrf, ...input })).status, 303)
      }
      await change({ action: 'login', account: 'owner', password: s.iamAdmin })
      const send = globalThis.fetch
      const consume = base + '/api/gateway/dispatch-authorizations/consume'
      let reached = 0,
        elapsed
      const revoke = async () => {
        const start = Date.now()
        await change({ action: 'revoke', subject: 'operator', client: 'workbench' })
        await eventually(() =>
          s.gdb.prepare("SELECT 1 FROM authority WHERE client='workbench' AND kind='revoke'").get(),
        )
        elapsed = Date.now() - start
      }
      t.mock.method(globalThis, 'fetch', async (url, init) => {
        if (url === consume && moment === 'before-consume') {
          reached++
          await revoke()
        }
        const r = await send(url, init)
        if (url === consume && r.ok && moment === 'late-permit') {
          reached++
          const { expiresAt } = await r.clone().json()
          const { setTimeout: pause } = await import('node:timers/promises')
          await pause(Math.max(1, expiresAt - Date.now() + 50))
        }
        if (url === s.resource + '/submit' && r.ok && moment === 'after-warehouse') {
          reached++
          await revoke()
        }
        return r
      })
      const result = await post('v1/enterprise/continue', command)
      assert.equal(reached, 1)
      assert.ok(
        result.status !== 200 || ['unknown', 'failed'].includes(result.data.status),
        JSON.stringify(result.data),
      )
      assert.ok(!result.body.includes('REQ-'))
      if (moment !== 'late-permit') {
        assert.ok(elapsed >= 0 && elapsed < 5000)
        t.diagnostic('本机撤权至网关可见 ' + elapsed + ' ms')
        assert.notEqual((await post('v1/enterprise/catalog')).status, 200)
      }
      const accepted = Number(moment === 'after-warehouse')
      assert.equal(s.count('dispatch'), accepted)
      assert.equal(s.count('applications'), accepted)
      assert.equal(s.gdb.prepare('SELECT status FROM orders').get().status, accepted ? 'pending' : 'unsent')
      assert.equal(s.stock(), 120)
    })
  }
}

import { orderFlow } from './onboarding.mjs'
for (const lost of [false, true])
  test('T58 已审写操作的企业授权、原号回读与发送次数 ' + (lost ? '回执未决' : '正常'), async (t) => {
    const { s, order, vote, invoke, consent, consumed, drop } = await orderFlow(t, { backend: 'hono' })
    assert.equal((await vote('reader', 0)).status, 200)
    assert.equal((await vote('reviewer', 1)).status, 200)
    const continuation = await consent()
    assert.equal(s.count('dispatch'), 0)
    if (lost) drop()
    const answer = await invoke(continuation)
    assert.equal(answer.status, 200, JSON.stringify(answer.data))
    assert.equal(answer.data.status, lost ? 'unknown' : 'pending')
    assert.ok(!('application' in answer.data))
    assert.equal(consumed.size, 1)
    assert.equal(s.count('applications'), 1)
    const replay = await invoke()
    assert.equal(replay.data.operationId, answer.data.operationId)
    assert.equal((await invoke({ args: { ...order.args, quantity: 3 } })).status, 409)
    const original = await invoke({}, 'operations/resolve')
    assert.equal(original.data.operationId, answer.data.operationId)
    assert.equal(s.count('dispatch'), 1)
    assert.equal(s.count('applications'), 1)
  })
