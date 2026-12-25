import { backends } from '../platform/fixture.mjs'
import { test } from 'node:test'
import assert from 'node:assert/strict'
import { DatabaseSync } from 'node:sqlite'
import { createPrivateKey } from 'node:crypto'
import { SignJWT } from 'jose'
import { Directory, settings } from '../../services/identity/src/store.ts'
import { workspace } from './workbench.mjs'
import { browser, random } from './support.mjs'

for (const backend of backends) {
  test(backend + ' AC09 登录回调绑定浏览器、状态、签发者，双窗口只能建立一个会话', async (t) => {
    const { s, f, b, base, post, login } = await workspace(t, backend)
    const db = new DatabaseSync(f.database + '.authorization', { readOnly: true })
    t.after(() => db.close())
    const count = () => db.prepare('SELECT count(*) n FROM web_session').get().n
    const callback = await login()
    assert.notEqual((await browser().go(callback)).location, base + '/#home')
    const bad = new URL(callback)
    bad.searchParams.set('state', random())
    assert.notEqual((await b.go(bad.href)).location, base + '/#home')
    assert.equal(count(), 0)
    const twice = await Promise.all([b.go(callback), b.go(callback)])
    assert.equal(twice.filter((r) => r.location === base + '/#home').length, 1)
    assert.equal(count(), 1)
    assert.equal((await post('start')).data.me.id, 'operator')
    const next = await login()
    const wrong = new URL(next)
    wrong.searchParams.set('iss', 'https://invalid.example')
    assert.notEqual((await b.go(wrong.href)).location, base + '/#home')
    assert.notEqual((await b.go(next)).location, base + '/#home')
    assert.equal(count(), 1)
    assert.equal(s.count('dispatch'), 0)
  })
  test(
    backend + ' AC83 登出通知按设备、事件和受众隔离，错误事件、仅主体、空 nonce 和改写重放均拒绝',
    async (t) => {
      const { s, f, b, base, login } = await workspace(t, backend)
      const db = new DatabaseSync(f.database + '.authorization', { readOnly: true })
      t.after(() => db.close())
      const active = () =>
        db
          .prepare('SELECT sid FROM web_session WHERE revoked IS NULL ORDER BY rowid')
          .all()
          .map((x) => x.sid)
      assert.equal((await b.go(await login())).status, 303)
      const other = browser()
      const auth = await other.go(base + '/api/oidc', {}, {}, true)
      const second = await other.login(auth.data.url, 'operator', s.pw)
      assert.equal((await other.go(second.href)).status, 303)
      const [sid, otherSid] = active()
      assert.ok(otherSid && sid !== otherSid)
      const dir = new Directory(settings.parse(s.config))
      const [jwk] = dir.keys()
      dir.db.close()
      const key = createPrivateKey({ key: jwk, format: 'jwk' })
      const event = 'http://schemas.openid.net/event/backchannel-logout'
      const sign = (changes) =>
        new SignJWT({ sid, events: { [event]: {} }, aud: 'workbench', jti: random(), ...changes })
          .setProtectedHeader({ alg: 'RS256', kid: jwk.kid, typ: 'logout+jwt' })
          .setIssuer(s.issuer)
          .setSubject('operator')
          .setIssuedAt()
          .setExpirationTime('2m')
          .sign(key)
      const logout = async (value) =>
        (await b.go(base + '/api/backchannel/logout', { logout_token: value }, { origin: null })).status
      for (const changes of [
        { aud: 'portal' },
        { sid: undefined },
        { events: {} },
        { nonce: '' },
        { events: { [event]: true } },
      ]) {
        assert.notEqual(await logout(await sign(changes)), 200)
        assert.equal(active().length, 2)
      }
      const jti = random(),
        token = await sign({ jti })
      assert.equal(await logout(token), 200)
      assert.equal(await logout(token), 200)
      assert.deepEqual(active(), [otherSid])
      assert.notEqual(await logout(await sign({ jti, sid: otherSid })), 200)
      assert.deepEqual(active(), [otherSid])
    },
  )
}

for (const backend of backends) {
  test(backend + ' · AC09 浏览器回调不能越过安装切版，失败事务不复用，重新登录使用新代次', async (t) => {
    const { writeFileSync } = await import('node:fs')
    const { f, b, base, login, cfg } = await workspace(t, backend)
    const pending = await login()
    await f.stop()
    writeFileSync(f.env.MIRA_AUTHORIZATION_CONFIG, JSON.stringify({ ...cfg, revision: 2 }), { mode: 0o600 })
    await f.start()
    const db = new DatabaseSync(f.database + '.authorization', { readOnly: true })
    t.after(() => db.close())
    for (let i = 0; i < 2; i++) assert.notEqual((await b.go(pending)).location, base + '/#home')
    assert.equal(db.prepare('SELECT COUNT(*) n FROM web_session').get().n, 0)
    assert.equal((await b.go(await login())).location, base + '/#home')
    assert.deepEqual(
      db
        .prepare('SELECT revision FROM web_session')
        .all()
        .map((r) => r.revision),
      [2],
    )
  })
}
