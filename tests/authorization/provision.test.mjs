import { test } from 'node:test'
import assert from 'node:assert/strict'
import { spawnSync } from 'node:child_process'
import { join } from 'node:path'
import { readFileSync, statSync } from 'node:fs'
import { data } from './support.mjs'

test('AZ10 两套 Java 验收安装隔离，重复初始化不得覆盖配置或账号', (t) => {
  const root = data(t)
  const seed = (home, port, ...args) =>
    spawnSync(process.execPath, ['scripts/authorization.mjs', 'init', ...args], {
      env: { ...process.env, MIRA_ACCESS_HOME: home, MIRA_AUTH_PORT: port },
      encoding: 'utf-8',
    })
  const configs = [data(t), root].map((home, i) => {
    const first = seed(home, i ? '58300' : '58290')
    assert.equal(first.status, 0, first.stderr)
    const folder = join(home, 'java')
    const read = (file) => {
      const path = join(folder, file + '.json')
      assert.equal(statSync(path).mode & 0o077, 0)
      return JSON.parse(readFileSync(path, 'utf8'))
    }
    const login = read('login')
    assert.equal(statSync(folder).mode & 0o077, 0)
    for (const a of login.accounts) assert.ok(!first.stdout.includes(a.password))
    return {
      login,
      app: read('workbench'),
      portal: read('portal'),
      gw: read('gateway'),
      iam: read('identity'),
    }
  })
  const [n, j] = configs
  assert.equal(n.app.origin, 'http://127.0.0.1:58300')
  assert.equal(j.app.origin, 'http://127.0.0.1:58310')
  assert.notEqual(n.login.accounts[0].password, j.login.accounts[0].password)
  assert.notEqual(n.gw.signer, j.gw.signer)
  assert.notEqual(n.app.secret, j.app.secret)
  assert.notEqual(n.iam.folder, j.iam.folder)
  for (const { app, portal, gw, iam } of configs) {
    assert.equal(app.issuer, iam.issuer)
    assert.equal(app.gateway, gw.origin)
    assert.equal(portal.mcp, gw.origin + '/api/mcp/t/' + gw.tenant + '/svc-stock/v1')
    assert.equal(gw.installations[0].origin, app.origin)
    for (const adapter of ['existing', 'exchange', 'enterprise']) {
      assert.equal(new URL(gw[adapter].url).origin, iam.issuer)
      assert.equal(gw[adapter].client.id, gw.downstream.id)
      const groups = iam.custody.filter((c) => c.adapter === adapter)
      assert.equal(groups.length, 8)
      assert.ok(groups.every((c) => c.subject === 'operator' && !c.allowWriteReuse))
      assert.equal(new Set(groups.map((c) => c.application + '.' + c.scope)).size, 8)
    }
    assert.equal(new Set(iam.custody.map((c) => c.id)).size, 24)
  }
  assert.notEqual(seed(root, '58300', 'java').status, 0)
  assert.deepEqual(JSON.parse(readFileSync(join(root, 'java/login.json'), 'utf8')), j.login)
})

test('AC30 仅显式登记时创建受管 MCP 单独配置，两个服务分开保管权限', (t) => {
  const root = data(t)
  const first = spawnSync(process.execPath, ['scripts/authorization.mjs', 'init', 'java'], {
    env: { ...process.env, MIRA_ACCESS_HOME: root, MIRA_AUTH_PORT: '58300', MIRA_REMOTE_STOCK_MCP: '1' },
    encoding: 'utf8',
  })
  assert.equal(first.status, 0, first.stderr)
  const read = (name) => JSON.parse(readFileSync(join(root, 'java', name + '.json'), 'utf8'))
  const gateway = read('gateway'),
    tool = read('stock-mcp'),
    iam = read('identity')
  assert.equal(tool.origin, 'http://127.0.0.1:58315')
  assert.equal(statSync(join(root, 'java', 'stock-mcp.json')).mode & 0o077, 0)
  assert.equal(tool.gateway, gateway.origin)
  assert.equal(tool.callbackKey, gateway.remoteStock.callbackKey)
  const caller = iam.clients.find((c) => c.id === tool.caller)
  assert.equal(caller.resource, tool.origin + '/mcp')
  assert.equal(caller.secret, gateway.remoteStock.caller.secret)
  const inspector = iam.clients.find((c) => c.id === tool.service.id)
  assert.deepEqual(inspector.inspect, [caller.resource])
  for (const v of [
    caller.secret,
    gateway.downstream.secret,
    gateway.signer,
    gateway.installations[0].secret,
    gateway.resource,
  ])
    assert.equal(JSON.stringify(tool).includes(v), false)
  assert.equal(JSON.stringify(gateway).includes(tool.service.secret), false)
})

for (const mode of ['dpop', 'rotation', 'assigned']) {
  test('独立安装 ' + mode + ' 只生成所选能力且默认不授权', (t) => {
    const root = data(t)
    const seed = spawnSync(process.execPath, ['scripts/authorization.mjs', 'init', 'java'], {
      env: { ...process.env, MIRA_ACCESS_HOME: root, MIRA_AUTH_PORT: '58300', MIRA_STOCK_PROFILE: mode },
      encoding: 'utf-8',
    })
    assert.equal(seed.status, 0, seed.stderr)
    const read = (name) => JSON.parse(readFileSync(join(root, 'java', name + '.json'), 'utf8'))
    const iam = read('identity'),
      g = read('gateway'),
      w = read('warehouse'),
      work = read('workbench'),
      a = iam.clients.find((x) => x.id === g.downstream.id)
    const published = read('login')
    if (mode === 'dpop') {
      assert.ok(g.dpop.privateKey)
      assert.equal(a.dpopJkt, g.dpop.jkt)
      assert.equal(w.enterprise.gatewayDpopJkt, g.dpop.jkt)
      assert.equal(iam.custody.length, 0)
      assert.ok(!g.enterprise && !g.exchange && !g.existing && !g.sharedVault)
      for (const cfg of [iam, w, work, published]) assert.ok(!JSON.stringify(cfg).includes(g.dpop.privateKey))
    } else if (mode === 'rotation') {
      assert.equal(a.refresh, true)
      assert.equal(g.sharedVault.rotateReads, true)
      assert.notEqual(g.sharedVault.key, g.key)
      assert.ok(!g.policy)
      assert.ok(!g.dpop && !work.scheduler)
    } else {
      assert.deepEqual(g.installations[0].modes, ['user', 'position', 'delegated'])
      assert.deepEqual(w.sites[0].positions, ['counter'])
      assert.deepEqual(work.scheduler.assignments, ['count', 'assisted'])
      assert.ok(iam.custody.find((c) => c.id === 'assisted').duty.parent === 'count')
      assert.equal(
        published.accounts.some((x) => x.id === 'counter'),
        false,
      )
      assert.ok(!JSON.stringify(published).includes(work.scheduler.key))
      assert.ok(read('platform').actors.find((x) => x.actor === 'counter' && !x.admin))
    }
  })
}
