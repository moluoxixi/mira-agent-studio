import { backends } from './workbench.mjs'
import { test } from 'node:test'
import assert from 'node:assert/strict'
import { createPrivateKey } from 'node:crypto'
import { SignJWT } from 'jose'
import { Directory, settings } from '../../services/identity/src/store.ts'
import { authorizationProbe, workspace } from './workbench.mjs'
import { browser, random } from './support.mjs'

for (const backend of backends) {
  test(backend + ' AC09 登录回调绑定浏览器、状态、签发者，双窗口只能建立一个会话', async (t) => {
    const { s, f, b, base, post, login } = await workspace(t, backend)
    const db = authorizationProbe(t, f)
    const count = () => db.prepare('SELECT count(*) n FROM m_login_session').get().n
    const callback = await login()
    assert.notEqual((await browser().go(callback)).location, base + '/#home')
    const bad = new URL(callback)
    bad.searchParams.set('state', random())
    assert.notEqual((await b.go(bad.href)).location, base + '/#home')
    assert.equal(count(), 0)
    const twice = await Promise.all([b.go(callback), b.go(callback)])
    assert.equal(twice.filter((r) => r.location === base + '/#home').length, 1)
    assert.equal(count(), 1)
    assert.equal((await post('v1/session')).data.actor, 'operator')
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
      const db = authorizationProbe(t, f)
      const active = () =>
        db
          .prepare('SELECT sid_hash FROM m_login_session WHERE revoked_ms IS NULL ORDER BY rowid')
          .all()
          .map((x) => x.sid_hash)
      assert.equal((await b.go(await login())).status, 303)
      const other = browser()
      const auth = await other.go(base + '/api/oidc', {}, {}, true)
      const second = await other.login(auth.data.url, 'operator', s.pw)
      assert.equal((await other.go(second.href)).status, 303)
      const [firstHash, otherHash] = active()
      assert.ok(otherHash && firstHash !== otherHash)
      const dir = new Directory(settings.parse(s.config))
      const [jwk] = dir.keys()
      const { open } = await import('../../services/shared/src/authority.ts')
      const [sid, otherSid] = dir.db
        .prepare(
          "SELECT locator, data FROM sessions WHERE kind='Session' AND account='operator' ORDER BY rowid",
        )
        .all()
        .map((row) => open(s.config.key, 'Session:' + row.locator, row.data).authorizations.workbench.sid)
      dir.db.close()
      const key = createPrivateKey({ key: jwk, format: 'jwk' })
      const event = 'http://schemas.openid.net/event/backchannel-logout'
      const sign = (changes, typ = 'logout+jwt') =>
        new SignJWT({ sid, events: { [event]: {} }, aud: 'workbench', jti: random(), ...changes })
          .setProtectedHeader({ alg: 'RS256', kid: jwk.kid, typ })
          .setIssuer(s.issuer)
          .setSubject('operator')
          .setIssuedAt()
          .setExpirationTime('2m')
          .sign(key)
      const logout = async (value) =>
        (await b.go(base + '/api/backchannel/logout', { logout_token: value }, { origin: null })).status
      assert.notEqual(await logout(await sign({}, 'at+jwt')), 200)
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
      assert.deepEqual(active(), [otherHash])
      assert.notEqual(await logout(await sign({ jti, sid: otherSid })), 200)
      assert.deepEqual(active(), [otherHash])
    },
  )
}

for (const backend of backends) {
  test(backend + ' · AC09 浏览器回调不能越过安装切版，失败事务不复用，重新登录使用新代次', async (t) => {
    const { f, b, base, login } = await workspace(t, backend)
    const pending = await login()
    await f.stop()
    f.config.tenants[0].oidc.epoch = 2
    f.config.tenants[0].identityEvents.epoch = 2
    await f.start()
    const db = authorizationProbe(t, f)
    for (let i = 0; i < 2; i++) assert.notEqual((await b.go(pending)).location, base + '/#home')
    assert.equal(db.prepare('SELECT COUNT(*) n FROM m_login_session').get().n, 0)
    assert.equal((await b.go(await login())).location, base + '/#home')
    assert.deepEqual(
      db
        .prepare(
          'SELECT b.epoch AS revision FROM m_login_session s JOIN m_iam_binding b USING(tenant_id,binding_id)',
        )
        .all()
        .map((r) => r.revision),
      [2],
    )
  })
}
