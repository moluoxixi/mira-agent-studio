import { backends } from '../platform/fixture.mjs'
import { test } from 'node:test'
import assert from 'node:assert/strict'
import { DatabaseSync } from 'node:sqlite'
import { workspace } from './workbench.mjs'
import { approve, startConsent } from './stack.mjs'
import { random, browser, data } from './support.mjs'
import { join } from 'node:path'
for (const backend of backends) {
  test(backend + ' 独立工作台登录、补授权、仓储审批、查单、退出', async (t) => {
    const { s, f, b, post, login, base } = await workspace(t, backend)
    const html = await b.go(base + '/')
    assert.equal(html.status, 200)
    const script = html.body.match(/src="(\/assets\/index-[^"]+.js)"/)?.[1]
    assert.ok(script)
    assert.equal((await b.go(base + script)).status, 200)
    assert.equal((await b.go(base + '/assets/oidc.json')).status, 404)
    const start = await post('start')
    assert.equal(start.data?.gate, 'login')
    assert.equal(start.data?.enterpriseOnly, true)
    assert.equal((await post('oidc', { returnTo: 'https://outside.invalid' })).status, 400)
    const cb = await login()
    const first = await b.go(cb)
    assert.equal(first.status, 303)
    assert.equal(first.location, base + '/#home')
    assert.notEqual((await b.go(cb)).location, base + '/#home')
    const session = await post('start')
    assert.equal(session.data.me.id, 'operator')
    assert.equal(session.data.team.id, 'sales')
    assert.equal((await post('v1/session')).data.actor, 'operator')
    assert.equal((await post('v1/knowledge/status')).data.state, 'unbound')
    assert.equal((await post('v1/session', {}, { authorization: 'Bearer ' + f.env.ADMIN })).status, 403)
    assert.equal((await post('v1/session', {}, { 'X-Mira-User': 'reviewer' })).status, 403)
    assert.ok(!session.body.includes('access_token'))
    assert.equal((await post('business', { op: 'list' }, { origin: 'https://outside.invalid' })).status, 403)
    assert.equal((await post('business', { op: 'list' })).status, 200)
    assert.equal((await post('gateway-admin', { op: 'status' })).status, 200)
    assert.equal(s.count('dispatch'), 0)
    const business = async (input) => {
      const response = await post('business', input)
      assert.equal(response.status, 200, JSON.stringify(response.data))
      return response.data
    }
    async function send(action, args) {
      const id = random()
      const draft = await business({ op: 'prepare', id, action, args })
      assert.equal(draft.state, 'draft')
      const waiting = await business({ op: 'confirm', id, revision: draft.revision })
      assert.equal(waiting.state, 'waiting')
      const before = s.count('dispatch')
      assert.notEqual(
        (await post('business', { op: 'continue', id, revision: waiting.revision })).status,
        200,
      )
      assert.equal(s.count('dispatch'), before)
      await approve(b, s, waiting.url)
      assert.equal(s.count('dispatch'), before)
      const ready = await business({ op: 'status', id })
      assert.equal(ready.state, 'ready')
      const attempt = { op: 'continue', id, revision: ready.revision }
      const replies = await Promise.all([post('business', attempt), post('business', attempt)])
      const result = replies.find((r) => r.status === 200)
      assert.ok(result, JSON.stringify(replies.map((r) => r.data?.code)))
      assert.equal(s.count('dispatch'), before + 1)
      assert.equal(result.data.id, id)
      return result.data
    }
    assert.equal((await send('stock.read', { sku: 'MILK-01' })).result.available, 120)
    const job = await send('stock.submit', { sku: 'MILK-01', quantity: 1 })
    assert.equal(job.result.status, 'pending')
    const operationId = job.result.operationId
    assert.equal((await s.decide(operationId, 'approve')).status, 'approved')
    assert.equal(s.stock(), 120)
    assert.equal((await s.decide(operationId, 'execute')).status, 'done')
    assert.equal(s.stock(), 119)
    const read = await send('stock.receipt', { operationId })
    assert.equal(read.result.status, 'done')
    assert.equal(read.result.after, 119)
    const original = (await business({ op: 'list' })).items.find((r) => r.id === job.id)
    assert.equal(original.result.status, 'done', '原申请和回执显示同一进度')
    assert.equal(original.result.receipt, read.result.receipt)
    assert.notEqual(
      (
        await post('business', {
          op: 'prepare',
          id: random(),
          action: 'stock.cancel',
          args: { original: operationId },
        })
      ).status,
      200,
    )
    assert.equal(
      s.gdb.prepare("SELECT count(*) n FROM calls WHERE origin='internal' AND state='finished'").get().n,
      3,
    )
    const db = new DatabaseSync(f.database + '.authorization', { readOnly: true })
    assert.equal(db.prepare('SELECT count(*) n FROM dispatch_permit WHERE consumed IS NOT NULL').get().n, 3)
    db.close()
    const old = [...b.cookies.get(base)].map(([k, v]) => k + '=' + v).join('; ')
    await f.stop()
    await f.start()
    assert.equal((await post('business', { op: 'list' })).data.items.length, 3)
    assert.equal((await post('logout')).status, 200)
    assert.equal((await post('logout')).status, 200)
    assert.equal((await post('business', { op: 'list' }, { cookie: old })).status, 401)
    assert.equal((await post('start')).data.gate, 'login')
  })
}

import { eventually } from './support.mjs'
for (const backend of backends)
  test(backend + ' AC49/79/81 企业终态和撤权经独立事件送达原安装', async (t) => {
    const path = join(data(t), 'vault.sqlite')
    const { s, f, b, login, post } = await workspace(t, backend, {
      push: true,
      gateway: { sharedVault: { path, key: random() } },
    })
    const vault = new DatabaseSync(path, { readOnly: true })
    t.after(() => vault.close())
    const pending = () =>
      vault
        .prepare('SELECT id FROM pending ORDER BY rowid')
        .all()
        .map((x) => x.id)
    await b.go(await login())
    const business = async (data) => (await post('business', data)).data
    const id = random()
    await business({ op: 'prepare', id, action: 'stock.submit', args: { sku: 'MILK-01', quantity: 1 } })
    const waiting = await business({ op: 'confirm', id, revision: 1 })
    await approve(b, s, waiting.url)
    const ready = await business({ op: 'status', id })
    const order = await business({ op: 'continue', id, revision: ready.revision })
    assert.equal(order.result.status, 'pending')
    const begin = async (action, args) => {
      const id = random()
      const draft = await business({ op: 'prepare', action, args, id })
      const task = await business({ op: 'confirm', id, revision: draft.revision })
      assert.equal(task.state, 'waiting')
      return task
    }
    // One authorized receipt, one unfinished callback and an unrelated read.
    const authorized = await begin('stock.receipt', { operationId: order.operationId })
    await approve(b, s, authorized.url)
    const unconfirmed = await begin('stock.receipt', { operationId: order.operationId })
    const consent = await startConsent(b, s, unconfirmed.url)
    const callback = await b.login(consent.location, 'operator', s.pw)
    assert.equal(callback.pathname, '/oauth/callback')
    const live = await begin('stock.read', { sku: 'MILK-01' })
    await approve(b, s, live.url)
    assert.deepEqual(
      pending(),
      [authorized, live].map((x) => x.url.split('/').at(-2)),
    )
    await f.stop()
    await s.decide(order.operationId, 'approve')
    await s.decide(order.operationId, 'execute')
    await eventually(
      () =>
        s.gdb.prepare('SELECT status FROM orders WHERE operation=?').get(order.operationId).status === 'done',
    )
    assert.equal((await b.go(callback.href)).status, 409)
    assert.deepEqual(pending(), [live.url.split('/').at(-2)])
    await f.start()
    await eventually(
      () => s.gdb.prepare('SELECT count(*) n FROM outbox WHERE confirmed IS NOT NULL').get().n === 3,
    )
    assert.equal((await business({ op: 'list' })).items.find((x) => x.id === id).result.status, 'done')
    for (const task of [authorized, unconfirmed]) {
      assert.equal((await business({ op: 'status', id: task.id })).state, 'cancelled')
      assert.equal(
        (await post('business', { op: 'continue', id: task.id, revision: task.revision })).status,
        409,
      )
    }
    assert.equal(s.count('dispatch'), 1)
    assert.equal(s.count('applications'), 1)
    const active = await business({ op: 'status', id: live.id })
    assert.equal(active.state, 'ready')
    assert.equal(
      (await business({ op: 'continue', id: live.id, revision: active.revision })).result.available,
      119,
    )
    assert.deepEqual(pending(), [])
    assert.equal(s.count('dispatch'), 2)
    const admin = browser()
    for (const input of [
      { action: 'login', account: 'owner', password: s.iamAdmin },
      { action: 'disable', subject: 'operator' },
    ]) {
      const csrf = (await admin.go(s.issuer + '/admin')).body.match(/name="csrf" value="([^"]+)"/)[1]
      assert.equal((await admin.go(s.issuer + '/admin', { csrf, ...input })).status, 303)
    }
    const db = new DatabaseSync(f.database + '.authorization', { readOnly: true })
    t.after(() => db.close())
    await eventually(() => db.prepare('SELECT revoked FROM web_session').get().revoked)
    assert.equal((await post('business', { op: 'list' })).status, 401)
  })

for (const backend of backends)
  test(backend + ' AC40/76 过期后同一原号重新确认，旧等待和旧命令均不能继续', async (t) => {
    const path = join(data(t), 'vault.sqlite')
    const { s, f, b, login, post } = await workspace(t, backend, {
      gateway: { sharedVault: { path, key: random() } },
    })
    const vault = new DatabaseSync(path, { readOnly: true })
    t.after(() => vault.close())
    const pending = () =>
      vault
        .prepare('SELECT id FROM pending')
        .all()
        .map((x) => x.id)
    await b.go(await login())
    const business = async (x) => {
      const response = await post('business', x)
      assert.equal(response.status, 200, JSON.stringify(response.data))
      return response.data
    }
    const id = random()
    await business({ op: 'prepare', id, action: 'stock.submit', args: { sku: 'MILK-01', quantity: 1 } })
    const first = await business({ op: 'confirm', id, revision: 1 })
    await approve(b, s, first.url)
    assert.deepEqual(pending(), [first.url.split('/').at(-2)])
    const db = new DatabaseSync(s.cfg.folder + '/gateway.sqlite')
    db.exec('UPDATE interactions SET expires=1;UPDATE intents SET expires=1')
    db.close()
    const expired = await business({ op: 'status', id })
    assert.equal(expired.state, 'expired')
    const second = await business({ op: 'renew', id, revision: expired.revision })
    assert.equal(second.operationId, first.operationId)
    assert.notEqual(second.url, first.url)
    assert.equal((await b.go(first.url)).status, 409)
    assert.deepEqual(pending(), [])
    await approve(b, s, second.url)
    assert.deepEqual(pending(), [second.url.split('/').at(-2)])
    assert.equal((await post('business', { op: 'cancel', id, revision: first.revision })).status, 409)
    const ready = await business({ op: 'status', id })
    assert.equal((await business({ op: 'continue', id, revision: ready.revision })).result.status, 'pending')
    assert.equal(s.count('applications'), 1)
    assert.deepEqual(pending(), [])
    assert.equal(s.gdb.prepare('SELECT count(*) n FROM intents').get().n, 2)
    assert.equal(s.gdb.prepare('SELECT count(*) n FROM orders').get().n, 1)
    const local = new DatabaseSync(f.database + '.authorization')
    local.prepare("UPDATE business_task SET state='sending',result=NULL WHERE id=?").run(id)
    local.exec('UPDATE dispatch_permit SET expires=1')
    local.close()
    const interrupted = (await business({ op: 'list' })).items.find((t) => t.id === id)
    assert.equal(interrupted.state, 'unknown')
    const recovered = await business({ op: 'recover', id, revision: interrupted.revision })
    assert.equal(recovered.result.status, 'pending')
    assert.equal(s.count('dispatch'), 1)
  })
for (const backend of backends)
  test(backend + ' AC12/51 网关停机时工作台先退出，重启后补投本次会话撤销，门户不受影响', async (t) => {
    const { serveGateway } = await import('../../services/gateway/src/main.ts')
    const { portalClient, lookup } = await import('./stack.mjs')
    const path = join(data(t), 'vault.sqlite')
    const { s, f, b, post, login } = await workspace(t, backend, {
      gateway: { sharedVault: { path, key: random() } },
    })
    const vault = new DatabaseSync(path, { readOnly: true })
    t.after(() => vault.close())
    await b.go(await login())
    const portal = await portalClient(s)
    const other = (await portal.call('stock_lookup', lookup)).error.data.elicitations[0]
    await approve(portal.b, s, other.url)
    const id = random()
    await post('business', { op: 'prepare', action: 'stock.read', id, args: lookup })
    const waiting = (await post('business', { op: 'confirm', id, revision: 1 })).data
    await approve(b, s, waiting.url)
    assert.equal((await post('business', { op: 'status', id })).data.state, 'ready')
    assert.equal(vault.prepare('SELECT count(*) n FROM pending').get().n, 2)
    await s.gateway.close()
    const logout = await post('logout')
    assert.equal(logout.status, 200)
    assert.equal(logout.data.global, false)
    assert.equal((await post('business', { op: 'list' })).status, 401)
    await f.stop()
    await f.start()
    const second = await serveGateway(s.cfg)
    t.after(second.close)
    await eventually(() => s.gdb.prepare("SELECT 1 FROM interactions WHERE state='closed'").get())
    assert.equal(s.gdb.prepare("SELECT count(*) n FROM blocked WHERE kind='session'").get().n, 1)
    assert.equal((await portal.rpc('ping')).status, 200)
    await eventually(() => vault.prepare('SELECT count(*) n FROM pending').get().n === 1)
    assert.equal(vault.prepare('SELECT id FROM pending').get().id, other.elicitationId)
    assert.equal(s.count('dispatch'), 0)
  })
for (const backend of backends)
  test(backend + ' AC10/47 刚登录即轮换签名密钥，新旧公钥过渡和停用旧键', async (t) => {
    const { s, login, b } = await workspace(t, backend)
    const keys = async () => (await b.go(s.issuer + '/jwks')).data.keys
    const initial = await keys()
    assert.equal(initial.length, 1)
    assert.equal((await b.go(await login())).status, 303)
    const admin = browser()
    const change = async (input) => {
      const csrf = (await admin.go(s.issuer + '/admin')).body.match(/name="csrf" value="([^"]+)"/)[1]
      assert.equal((await admin.go(s.issuer + '/admin', { csrf, ...input })).status, 303)
    }
    await change({ action: 'login', account: 'owner', password: s.iamAdmin })
    await change({ action: 'rotate' })
    const both = await keys()
    assert.equal(both.length, 2)
    assert.ok(both.every((k) => k.kty === 'RSA' && !k.d && !k.p))
    assert.equal((await b.go(await login())).status, 303)
    await change({ action: 'retire', kid: initial[0].kid })
    const only = await keys()
    assert.equal(only.length, 1)
    assert.notEqual(only[0].kid, initial[0].kid)
    assert.equal((await b.go(await login())).status, 303)
    assert.equal(s.count('dispatch'), 0)
  })

for (const backend of backends)
  test(backend + ' AC12 上游注销实际超时前已拒旧会话，重试注销幂等，独立门户授权仍可用', async (t) => {
    const { createServer } = await import('node:http')
    const { once } = await import('node:events')
    const { serveIdentity } = await import('../../services/identity/src/main.ts')
    const { portalClient, lookup, continueCall } = await import('./stack.mjs')
    const { s, b, login, post, base } = await workspace(t, backend)
    await b.go(await login())
    const portal = await portalClient(s)
    const saved = b.cookies.get(base).get('mira_session')
    assert.ok(saved)
    const old = { cookie: 'mira_session=' + saved }
    const id = random()
    await post('business', { op: 'prepare', id, action: 'stock.read', args: lookup })
    const pending = (await post('business', { op: 'confirm', id, revision: 1 })).data
    await approve(b, s, pending.url)
    const ready = (await post('business', { op: 'status', id })).data
    assert.equal(ready.state, 'ready')
    await s.iam.close()
    let seen = 0
    const silent = createServer((req, res) => {
      req.resume()
      if (req.url === '/iam/v1/logout') seen++
      else res.writeHead(503).end()
    }).listen(Number(new URL(s.issuer).port), '127.0.0.1')
    await once(silent, 'listening')
    const stop = async () => {
      if (!silent.listening) return
      const closed = once(silent, 'close')
      silent.close()
      silent.closeAllConnections()
      await closed
    }
    t.after(stop)
    const logout = post('logout')
    await eventually(() => seen === 1)
    assert.equal((await post('business', { op: 'continue', id, revision: ready.revision }, old)).status, 401)
    const ended = await logout
    assert.equal(ended.status, 200)
    assert.deepEqual(ended.data, { ok: true, upstream: false, global: false })
    assert.deepEqual((await post('logout', {}, old)).data, ended.data)
    assert.equal(seen, 1)
    await stop()
    const started = await serveIdentity(s.config)
    t.after(started.close)
    assert.equal((await post('start', {}, old)).data.gate, 'login')
    assert.equal((await post('v1/session', {}, old)).status, 401)
    assert.equal((await post('business', { op: 'list' }, old)).status, 401)
    await eventually(() => s.gdb.prepare("SELECT 1 FROM interactions WHERE state='closed'").get())
    assert.equal(s.count('dispatch'), 0)
    assert.equal((await portal.rpc('ping')).status, 200)
    const result = await continueCall(s, portal, 'stock_lookup', lookup)
    assert.equal(result.result.result.structuredContent.available, 120)
    assert.equal(s.count('dispatch'), 1)
  })
