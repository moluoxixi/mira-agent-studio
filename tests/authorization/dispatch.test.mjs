import { backends } from '../platform/fixture.mjs'
import { test } from 'node:test'
import assert from 'node:assert/strict'
import { DatabaseSync } from 'node:sqlite'
import { workspace } from './workbench.mjs'
import { approve, lookup } from './stack.mjs'
import { basic, random } from './support.mjs'

for (const backend of backends)
  for (const failure of ['revoked', 'lost']) {
    test(
      backend + ' AC81/82 最终回验已消费，网关提交前' + (failure === 'revoked' ? '收到撤权' : '回验响应丢失'),
      async (t) => {
        const { s, f, b, post, login, base } = await workspace(t, backend)
        assert.equal((await b.go(await login())).status, 303)
        const db = new DatabaseSync(f.database + '.authorization', { readOnly: true })
        t.after(() => db.close())
        const id = random(),
          args = { ...lookup, quantity: 1 }
        const business = async (op, extra = {}) => {
          const r = await post('business', { op, id, ...extra })
          assert.equal(r.status, 200, op + ' ' + r.status)
          return r.data
        }
        const start = await business('prepare', { action: 'stock.submit', args })
        const waiting = await business('confirm', { revision: start.revision })
        await approve(b, s, waiting.url)
        const ready = await business('status')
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
        const command = { op: 'continue', revision: ready.revision, id }
        assert.notEqual((await post('business', command)).status, 200)
        assert.equal(fired, 1)
        if (failure === 'revoked') assert.equal(ack, 200)
        assert.equal(
          db.prepare('SELECT count(*) n FROM dispatch_permit WHERE consumed IS NOT NULL').get().n,
          1,
        )
        assert.equal(s.gdb.prepare('SELECT count(*) n FROM dispatches').get().n, 0)
        assert.equal(s.gdb.prepare('SELECT status FROM orders').get().status, 'unsent')
        assert.notEqual((await post('business', command)).status, 200)
        assert.equal(s.count('dispatch'), 0)
        assert.equal(s.stock(), 120)
        if (failure === 'lost') {
          const unknown = await business('status')
          assert.equal(unknown.state, 'unknown')
          const recovered = await business('recover', { revision: unknown.revision })
          assert.equal(recovered.state, 'expired')
          assert.equal(s.count('dispatch'), 0)
          const renewed = await business('renew', { revision: recovered.revision })
          assert.equal(renewed.operationId, waiting.operationId)
          assert.equal(renewed.state, 'waiting')
          assert.equal(s.count('dispatch'), 0)
          await approve(b, s, renewed.url)
          const recheck = await business('status')
          const written = await business('continue', { revision: recheck.revision })
          assert.equal(written.result.status, 'pending')
          assert.equal(s.count('dispatch'), 1)
          assert.equal(s.gdb.prepare('SELECT count(*) n FROM orders').get().n, 1)
        }
      },
    )
  }

for (const backend of backends) {
  for (const moment of ['before-consume', 'after-warehouse', 'late-permit']) {
    test(backend + ' AC42/49/81 撤权与交付边界 ' + moment, async (t) => {
      const { s, b, post, login, base } = await workspace(t, backend)
      assert.equal((await b.go(await login())).status, 303)
      const { browser, eventually } = await import('./support.mjs')
      const changes = browser()
      const change = async (input) => {
        const page = await changes.go(s.issuer + '/admin')
        const csrf = page.body.match(/name="csrf" value="([^"]+)"/)[1]
        assert.equal((await changes.go(s.issuer + '/admin', { csrf, ...input })).status, 303)
      }
      await change({ action: 'login', account: 'owner', password: s.iamAdmin })
      const id = random(),
        args = { ...lookup, quantity: 1 }
      const job = async (op, data = {}) => {
        const r = await post('business', { op, id, ...data })
        assert.equal(r.status, 200)
        return r.data
      }
      const draft = await job('prepare', { action: 'stock.submit', args })
      const waiting = await job('confirm', { revision: draft.revision })
      await approve(b, s, waiting.url)
      const ready = await job('status')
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
      const result = await post('business', { op: 'continue', id, revision: ready.revision })
      assert.equal(reached, 1)
      assert.notEqual(result.status, 200)
      assert.ok(!result.body.includes('REQ-'))
      if (moment !== 'late-permit') {
        assert.ok(elapsed >= 0 && elapsed < 5000)
        t.diagnostic('本机撤权至网关可见 ' + elapsed + ' ms')
        assert.notEqual((await post('business', { op: 'list' })).status, 200)
      }
      const accepted = Number(moment === 'after-warehouse')
      assert.equal(s.count('dispatch'), accepted)
      assert.equal(s.count('applications'), accepted)
      assert.equal(s.gdb.prepare('SELECT status FROM orders').get().status, accepted ? 'pending' : 'unsent')
      assert.equal(s.stock(), 120)
    })
  }
}
