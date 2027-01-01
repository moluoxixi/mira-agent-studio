import { test } from 'node:test'
import assert from 'node:assert/strict'
import { spawnSync } from 'node:child_process'
import { join } from 'node:path'
import { readFileSync, statSync } from 'node:fs'
import { data } from './support.mjs'

test('AZ10 两套 Java 验收安装隔离，重复初始化不得覆盖配置或账号', (t) => {
  const root = data(t)
  const seed = (home, port, ...args) =>
    spawnSync(process.execPath, ['tools/dev/authorization.mjs', 'init', ...args], {
      env: { ...process.env, MIRA_ACCESS_HOME: home, MIRA_PLATFORM_PORT: port },
      encoding: 'utf-8',
    })
  const configs = [data(t), root].map((home, i) => {
    const first = seed(home, i ? '58310' : '58300')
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
      profile: read('platform'),
      keys: read('private'),
      app: read('gateway-client'),
      portal: read('portal'),
      gw: read('gateway'),
      iam: read('identity'),
    }
  })
  const [n, j] = configs
  assert.equal(n.login.workbench, 'http://127.0.0.1:58300')
  assert.equal(j.login.workbench, 'http://127.0.0.1:58310')
  assert.notEqual(n.login.accounts[0].password, j.login.accounts[0].password)
  assert.notEqual(n.gw.signer, j.gw.signer)
  assert.notEqual(n.keys.MIRA_OIDC_KEY, j.keys.MIRA_OIDC_KEY)
  assert.notEqual(n.iam.folder, j.iam.folder)
  assert.notEqual(n.profile.installationId, j.profile.installationId)
  assert.notEqual(n.keys.MIRA_DEPLOYMENT_KEY, j.keys.MIRA_DEPLOYMENT_KEY)
  for (const { login, app, profile, keys, portal, gw, iam } of configs) {
    assert.equal(profile.schemaVersion, 'DB03')
    assert.equal(profile.dialect, 'sqlite')
    assert.equal(profile.rehearsal, true)
    assert.ok(!('actors' in profile))
    const [{ tenant, oidc, identityEvents, members }] = profile.tenants
    assert.ok(members.every((member) => !('tokenEnv' in member)))
    assert.equal(tenant, app.tenant)
    assert.equal(oidc.issuer, iam.issuer)
    assert.equal(oidc.origin, login.workbench)
    assert.equal(keys[oidc.secretEnv], iam.clients.find((x) => x.id === oidc.client).secret)
    assert.equal(keys[identityEvents.keyEnv], iam.events.find((x) => x.client === oidc.client).key)
    assert.notEqual(keys.MIRA_DB03_JOURNAL_KEY, keys[profile.keyEnv])
    assert.ok(!JSON.stringify(profile).includes(keys[profile.keyEnv]))
    assert.equal(app.gateway, gw.origin)
    assert.equal(portal.mcp, gw.origin + '/api/mcp/t/' + gw.tenant + '/svc-stock/v1')
    assert.equal(gw.installations[0].origin, oidc.origin)
    for (const adapter of ['existing', 'exchange', 'enterprise']) {
      assert.equal(new URL(gw[adapter].url).origin, iam.issuer)
      assert.equal(gw[adapter].client.id, gw.downstream.id)
      const groups = iam.custody.filter((c) => c.adapter === adapter)
      assert.equal(groups.length, 4)
      assert.ok(groups.every((c) => c.application === 'portal' && c.chain === 'portal'))
      assert.ok(groups.every((c) => c.subject === 'operator' && !c.allowWriteReuse))
      assert.equal(new Set(groups.map((c) => c.application + '.' + c.scope)).size, 4)
    }
    assert.equal(new Set(iam.custody.map((c) => c.id)).size, 12)
  }
  assert.notEqual(seed(root, '58300', 'java').status, 0)
  assert.deepEqual(JSON.parse(readFileSync(join(root, 'java/login.json'), 'utf8')), j.login)
})

test('AC30 仅显式登记时创建受管 MCP 单独配置，两个服务分开保管权限', (t) => {
  const root = data(t)
  const first = spawnSync(process.execPath, ['tools/dev/authorization.mjs', 'init', 'java'], {
    env: { ...process.env, MIRA_ACCESS_HOME: root, MIRA_PLATFORM_PORT: '58300', MIRA_REMOTE_STOCK_MCP: '1' },
    encoding: 'utf8',
  })
  assert.equal(first.status, 0, first.stderr)
  const read = (name) => JSON.parse(readFileSync(join(root, 'java', name + '.json'), 'utf8'))
  const gateway = read('gateway'),
    tool = read('stock-mcp'),
    iam = read('identity')
  assert.equal(tool.origin, 'http://127.0.0.1:58305')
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
    const seed = spawnSync(process.execPath, ['tools/dev/authorization.mjs', 'init', 'java'], {
      env: { ...process.env, MIRA_ACCESS_HOME: root, MIRA_PLATFORM_PORT: '58300', MIRA_STOCK_PROFILE: mode },
      encoding: 'utf-8',
    })
    assert.equal(seed.status, 0, seed.stderr)
    const read = (name) => JSON.parse(readFileSync(join(root, 'java', name + '.json'), 'utf8'))
    const iam = read('identity'),
      g = read('gateway'),
      w = read('warehouse'),
      work = read('platform').tenants[0],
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
      assert.ok(!g.dpop && !work.staffInventory)
    } else {
      assert.deepEqual(g.installations[0].modes, ['user', 'position', 'delegated'])
      assert.deepEqual(w.sites[0].positions, ['counter'])
      assert.deepEqual(
        work.staffInventory.map((item) => item.id),
        ['count', 'assisted'],
      )
      assert.ok(iam.custody.find((c) => c.id === 'assisted').duty.parent === 'count')
      assert.equal(
        published.accounts.some((x) => x.id === 'counter'),
        false,
      )
      assert.deepEqual(work.staffPrincipals, [{ staffId: 'counter', principal: 'counter', spaceId: 'sales' }])
      assert.ok(!work.members.some((x) => x.actor === 'counter'))
    }
  })
}

import {
  onboard,
  form,
  materials,
  importRequest,
  reviewRequest,
  publishInput,
  onboarding,
} from './onboarding.mjs'
import { random } from './support.mjs'

test('AI16/T65 · seven approved source formats, one operation, no sample dispatch or duplicated service', async (t) => {
  const { ok, f, s, calls } = await onboard(t, { backend: 'hono' })
  const existing = await ok('publishService', publishInput(await ok('verifyTools', form())))
  const all = materials(existing)
  const data = importRequest([
    ...all,
    all[0],
    { kind: 'markdown', sourceId: 'pending', text: 'GET /fresh inputs: other' },
    { kind: 'requirement', sourceId: 'need', text: '希望看到跨店借调明细' },
  ])
  const before = calls.length
  const draft = await ok('importTools', data)
  assert.deepEqual(await ok('readResult', { requestId: data.requestId }), draft)
  assert.deepEqual(await ok('importTools', data), draft)
  assert.equal(calls.length, before)
  assert.deepEqual(
    draft.items.map((item) => item.state),
    ['ready', 'blocked', 'requirement'],
  )
  const [ready, blocked] = draft.items
  assert.deepEqual(
    ready.evidence.map((e) => e.kind),
    all.map((s) => s.kind),
  )
  assert.deepEqual(
    ready.evidence.map((e) => e.location),
    [
      'branches/v1/tools/store_inventory_list',
      'paths./branches.get',
      'paths./branches.get',
      'paragraph 2',
      'line 3',
      'curl.request',
      '$.rows[0]',
    ],
  )
  assert.ok(ready.evidence.every((e) => e.digest.length === 43 && e.sourceId))
  assert.equal(ready.proposal.operation, 'locations')
  assert.ok(!JSON.stringify(draft).includes('EXAMPLE'))
  const rejected = reviewRequest(draft)
  rejected.imported.selected = [blocked.digest]
  assert.equal((await f.call(onboarding + 'verifyTools', rejected)).status, 409)
  const swapped = structuredClone(reviewRequest(draft))
  swapped.tools[0].fields = ['sku']
  assert.equal((await f.call(onboarding + 'verifyTools', swapped)).status, 409)
  assert.equal(calls.length, before)
  const verified = await ok('verifyTools', reviewRequest(draft))
  assert.equal(verified.state, 'verified')
  assert.deepEqual(calls.slice(before), [{ store: 'HZ01', path: '/inventory/branches' }])
  const publication = publishInput(verified)
  const opened = await ok('publishService', publication)
  assert.deepEqual(await ok('publishService', publication), opened)
  assert.equal(opened.tools.length, 1)
  assert.equal(opened.version, 1)
  assert.match(opened.address, /svc-imported\/v1$/)
  assert.deepEqual(Object.keys(opened.connection).sort(), ['type', 'url'])
  const repeated = await ok('importTools', importRequest(all, { expectedRevision: 1 }))
  const repeatedReview = await ok('verifyTools', reviewRequest(repeated))
  assert.equal((await f.call(onboarding + 'publishService', publishInput(repeatedReview))).status, 409)
  const fixed = await ok(
    'importTools',
    importRequest([{ kind: 'word', sourceId: 'fixed', text: 'GET /fresh 参数：store' }], {
      serviceId: 'revised',
    }),
  )
  assert.equal((await ok('verifyTools', reviewRequest(fixed))).state, 'verified')
  assert.equal(calls.at(-1).path, '/inventory/fresh')
  assert.equal(
    s.gdb.prepare("SELECT count(*) n FROM onboarding_services WHERE service_id='imported'").get().n,
    1,
  )
  const log = s.gdb.prepare("SELECT receipt FROM onboarding_receipts WHERE operation='importTools'").all()
  assert.doesNotMatch(JSON.stringify(log), /EXAMPLE|curl -X|希望看到|openapi.{1,3}3.1/)
  assert.equal(s.count('dispatch'), 0)
  await f.reject(403, 'FORBIDDEN', onboarding + 'importTools', { ...data, requestId: random() }, 'reader')
})
