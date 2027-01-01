import { test } from 'node:test'
import assert from 'node:assert/strict'
import { spawn, spawnSync } from 'node:child_process'
import { once } from 'node:events'
import { randomInt } from 'node:crypto'
import { existsSync, readFileSync, writeFileSync } from 'node:fs'
import { createServer } from 'node:net'
import { DatabaseSync } from 'node:sqlite'
import { join } from 'node:path'
import { testEnvironment } from '../../tools/verify/test-suites.ts'
import { backends, workspace } from './workbench.mjs'
import { approve } from './stack.mjs'
import { browser, data, eventually, random } from './support.mjs'

async function ports() {
  for (let attempt = 0; attempt < 20; attempt++) {
    const listeners = []
    try {
      // Keep the server block out of the dynamic client-port range used by the OIDC flow.
      const port = randomInt(18000, 40000)
      for (let i = 0; i < 6; i++) {
        const probe = createServer().listen(port + i, '127.0.0.1')
        listeners.push(probe)
        await once(probe, 'listening')
      }
      return String(port)
    } catch (error) {
      if (!['EADDRINUSE', 'ERR_SOCKET_BAD_PORT'].includes(error.code)) throw error
    } finally {
      for (const probe of listeners) probe.close()
    }
  }
  throw Error('找不到空闲端口')
}

async function launch(env, mode, ...args) {
  const desktop = mode === 'desktop'
  const child = spawn(
    desktop ? './启动 Mira.command' : process.execPath,
    desktop ? [] : ['tools/dev/authorization.mjs', mode, ...args],
    { env, stdio: ['ignore', 'pipe', 'pipe'] },
  )
  const closed = once(child, 'close')
  const stop = async () => {
    if (child.exitCode === null && child.signalCode === null) child.kill()
    await closed
  }
  const marker = mode === 'services' ? '外部门户已就绪' : 'DB03 工作台已启动'
  let output = ''
  try {
    await new Promise((resolve, reject) => {
      const timer = setTimeout(() => reject(Error('启动超时 ' + mode)), 30000)
      child.stdout.setEncoding('utf8').on('data', (text) => {
        output += text
        if (output.includes(marker)) {
          clearTimeout(timer)
          resolve()
        }
      })
      let failure
      child.stderr.setEncoding('utf8').on('data', (text) => {
        failure ??= text.match(
          /EADDRINUSE|MIRA_PLATFORM_START_FAILED|MIRA_HONO_START_FAILED|ENOENT|ERR_MODULE_NOT_FOUND/,
        )?.[0]
      })
      child.once('error', reject)
      child.once('close', (code) => {
        clearTimeout(timer)
        reject(Error(mode + ' 未就绪，退出码 ' + code + ' ' + (failure ?? '')))
      })
    })
    return stop
  } catch (error) {
    await stop()
    throw error
  }
}

async function installed(t, backend) {
  const parent = data(t)
  const port = await ports()
  const env = {
    ...testEnvironment(),
    MIRA_ACCESS_HOME: parent,
    [backend === 'java' ? 'MIRA_PLATFORM_PORT' : 'MIRA_HONO_PORT']: port,
  }
  const home = join(parent, backend)
  const seed = spawnSync(process.execPath, ['tools/dev/authorization.mjs', 'init', backend], { env })
  assert.equal(seed.status, 0)
  const login = JSON.parse(readFileSync(join(home, 'login.json'), 'utf8'))
  assert.equal(login.workbench, 'http://127.0.0.1:' + port)
  return { env, home, login }
}

async function checkWorkbench(backend, login, readOnly = false) {
  const b = browser()
  const base = login.workbench
  const post = (path, body = {}, extra = {}) => b.go(base + '/api/' + path, body, extra, true)
  assert.deepEqual((await b.go(base + '/api/v1/profile')).data, { schemaVersion: 'DB03', backend })
  const html = await b.go(base + '/')
  assert.equal(html.status, 200)
  assert.equal(html.body, readFileSync('apps/web/dist/index.html', 'utf8'))
  const script = html.body.match(/src="(\/assets\/index-[^"]+.js)"/)?.[1]
  assert.ok(script)
  assert.equal((await b.go(base + script)).status, 200)
  assert.equal((await b.go(base + '/assets/oidc.json')).status, 404)
  assert.equal((await post('v1/session')).status, 401)
  assert.equal((await post('oidc', { returnTo: 'https://outside.invalid' })).status, 400)
  const start = await post('oidc')
  assert.equal(start.status, 200)
  const cb = await b.login(start.data.url, 'operator', login.accounts[0].password)
  const first = await b.go(cb.href)
  assert.equal(first.status, 303)
  assert.equal(first.location, base + '/#home')
  assert.notEqual((await b.go(cb.href)).location, base + '/#home')
  const session = await post('v1/session', {}, { 'X-Mira-Space': 'sales' })
  assert.equal(session.data.actor, 'operator')
  assert.equal(session.data.space, 'sales')
  assert.equal((await post('v1/spaces/list')).data.items[0].spaceId, 'sales')
  assert.ok(!session.body.includes('access_token'))
  assert.equal((await post('v1/session', {}, { authorization: 'Bearer ' + random() })).status, 401)
  assert.equal((await post('v1/session', {}, { 'X-Mira-User': 'reviewer' })).status, 401)
  assert.equal((await post('v1/enterprise/catalog', {}, { origin: 'https://outside.invalid' })).status, 403)
  assert.equal((await post('v1/enterprise/catalog')).data.state, 'ready')
  const probe = await post('v1/enterprise/policy', { requestId: 'probe', op: 'probe' })
  assert.equal(probe.data.checks.warehouse, true)
  const draft = {
    id: 'stock',
    title: '库存核对',
    requestId: 'draft',
    expectedRevision: 0,
    requirements: { schemaVersion: 1, vocabularyRevision: 1, confirmed: true, items: [] },
    manifest: '---\nname: stock\ndescription: 只读核对\n---\n核对台账\n',
    files: [],
    deleted: [],
  }
  if (!readOnly) {
    const saved = await post('v1/skills/save', draft)
    assert.equal(saved.data.revision, 1)
    const published = await post('v1/skills/publish', {
      id: draft.id,
      requestId: 'publish',
      expectedRevision: 1,
    })
    assert.equal(published.data.version, 1)
  }
  assert.equal((await post('v1/skills/read', { id: draft.id, version: 1 })).data.manifest, draft.manifest)
  assert.equal((await post('logout')).status, 200)
  assert.equal((await post('v1/session')).status, 401)
}

async function purchasePortal(login, home) {
  const b = browser()
  const url = login.portal + '/'
  const page = async () => (await b.go(url)).body
  const post = async (action, fields) => {
    const csrf = (await page()).match(/name="csrf" value="([^"]+)"/)?.[1]
    assert.ok(csrf)
    const result = await b.go(url, { action, csrf, ...fields })
    assert.equal(result.status, 303)
    return result.location
  }
  const pw = login.accounts[0].password
  const callback = await b.login(await post('login'), 'operator', pw)
  assert.equal((await b.go(callback.href)).status, 303)
  return async () => {
    await post('prepare', { type: 'stock_lookup', sku: 'MILK-01' })
    const task = (await page()).match(/name="task" value="([^"]+)"/)?.[1]
    assert.ok(task)
    await post('confirm', { task })
    const consent = (await page()).match(/href="([^"]+\/start)"/)?.[1]
    if (consent) {
      await approve(b, { pw }, consent)
      await post('status', { task })
      await post('continue', { task })
    }
    assert.match(await page(), /120/)
    const db = new DatabaseSync(join(home, 'warehouse/inventory.sqlite'), { readOnly: true })
    try {
      return db.prepare("SELECT COUNT(*) n FROM dispatch WHERE client='portal' AND action='stock'").get().n
    } finally {
      db.close()
    }
  }
}

for (const mode of ['java', 'desktop', 'hono']) {
  test('T74 AI25 · ' + mode + ' 新装、OIDC、选空间、发布只读资源及独立门户核对', async (t) => {
    const backend = mode === 'desktop' ? 'java' : mode
    const { env, home, login } = await installed(t, backend)
    const stops = []
    try {
      if (mode === 'desktop') {
        stops.push(await launch(env, mode))
      } else {
        stops.push(await launch(env, 'services', backend))
        stops.push(await launch(env, backend + '-only'))
      }
      await checkWorkbench(backend, login)
      assert.ok(existsSync(join(home, 'control/db03.sqlite')))
      assert.ok(existsSync(join(home, 'witness/control.sqlite')))
      assert.equal(existsSync(join(home, 'java.sqlite')), false)
      const stock = await purchasePortal(login, home)
      assert.equal(await stock(), 1)
      if (mode !== 'desktop') {
        // Another process cannot announce success by querying the active owner's endpoint.
        await assert.rejects(launch(env, backend + '-only'), /未就绪/)
        assert.deepEqual(await (await fetch(login.workbench + '/api/v1/profile')).json(), {
          backend,
          schemaVersion: 'DB03',
        })
        await stops.pop()()
        await assert.rejects(fetch(login.workbench + '/api/v1/profile'))
        assert.equal(await stock(), 2)
        const profile = join(home, 'platform.json')
        const original = readFileSync(profile)
        const database = join(home, 'control/db03.sqlite')
        const snapshot = readFileSync(database)
        const mismatch = JSON.stringify({ ...JSON.parse(original), installationId: backend + '-different' })
        writeFileSync(profile, mismatch)
        await assert.rejects(launch(env, backend + '-only'), /未就绪/)
        assert.deepEqual(readFileSync(database), snapshot)
        assert.equal(readFileSync(profile, 'utf8'), mismatch)
        writeFileSync(profile, original)
      } else {
        await stops.pop()()
        stops.push(await launch(env, 'java'))
        await checkWorkbench(backend, login, true)
      }
    } finally {
      for (const stop of stops.reverse()) await stop()
    }
  })
}

test('T74 AI25 · 启动时版本、方言、密钥错误均保留原件且不建库', async (t) => {
  const { env, home } = await installed(t, 'java')
  for (const [file, change] of [
    ['platform', { schemaVersion: undefined }],
    ['platform', { schemaVersion: 'DB02' }],
    ['platform', { dialect: 'mysql' }],
    ['private', { MIRA_DEPLOYMENT_KEY: undefined }],
    ['private', { MIRA_DB03_JOURNAL_KEY: undefined }],
    ['private', { MIRA_OIDC_KEY: undefined }],
    ['private', { MIRA_IDENTITY_EVENTS_KEY: undefined }],
    ['private', { MIRA_TEST_ADMIN: random() }],
  ]) {
    const path = join(home, file + '.json')
    const before = readFileSync(path)
    const invalid = JSON.stringify({ ...JSON.parse(before), ...change })
    writeFileSync(path, invalid)
    const failure = spawnSync(process.execPath, ['tools/dev/authorization.mjs', 'java'], {
      env,
      timeout: 5000,
    })
    assert.equal(failure.status, 1)
    assert.equal(readFileSync(path, 'utf8'), invalid)
    for (const name of [
      'control/db03.sqlite',
      'witness/control.sqlite',
      'java.sqlite',
      'java.sqlite.authorization',
    ])
      assert.equal(existsSync(join(home, name)), false)
    writeFileSync(path, before)
  }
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
    const { serveIdentity } = await import('../../apps/identity/src/main.ts')
    const { portalClient, lookup, continueCall } = await import('./stack.mjs')
    const { s, b, login, post, base } = await workspace(t, backend)
    await b.go(await login())
    const portal = await portalClient(s)
    const saved = b.cookies.get(base).get('mira_db03')
    assert.ok(saved)
    const old = { cookie: 'mira_db03=' + saved }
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
    const logout = post('logout', { enterprise: true })
    await eventually(() => seen === 1)
    assert.equal((await post('v1/session', {}, old)).status, 401)
    const ended = await logout
    assert.equal(ended.status, 503)
    assert.deepEqual((await post('logout', { enterprise: true }, old)).data, {
      local: true,
      enterprise: false,
    })
    assert.equal(seen, 1)
    await stop()
    const started = await serveIdentity(s.config)
    t.after(started.close)
    assert.equal((await post('v1/session', {}, old)).status, 401)
    assert.equal((await post('v1/enterprise/catalog', {}, old)).status, 401)
    assert.equal(s.count('dispatch'), 0)
    assert.equal((await portal.rpc('ping')).status, 200)
    const result = await continueCall(s, portal, 'stock_lookup', lookup)
    assert.equal(result.result.result.structuredContent.available, 120)
    assert.equal(s.count('dispatch'), 1)
  })

import { handoff, request, resume } from '../platform/db03-dependencies.mjs'

for (const backend of backends) {
  test('T69 | ' + backend + ' 先补工具后补技能，重复提交不二次起稿', async (t) => {
    const { f, read, update, assign, confirm, tool, skill, original, ok } = await handoff(t, backend)
    const first = await assign('tool')
    const second = await assign('skill')
    const ref = await tool()
    const submit = update(first, 'submit', { ref })
    const ready = await f.ok(request, submit, 'reader')
    const result = await f.ok(request, update(second, 'submit', { ref: await skill() }))
    assert.deepEqual(await f.ok(request, submit, 'reader'), ready)
    await f.reject(409, 'SUBMISSION_CONFLICT', request, { ...submit, ref: { ...ref, version: 2 } }, 'reader')
    assert.deepEqual((await read(ready)).result.fields, ['sku', 'available'])
    const proposal = await confirm(ready)
    const author = await f.ok(request, proposal)
    assert.deepEqual(await f.ok(request, proposal), author)
    assert.equal(author.draftRevision, 2)
    const accepted = await f.ok(request, await confirm(result))
    assert.equal(accepted.draftRevision, 3)
    const config = (await original()).config
    assert.deepEqual(config.tools[0].fields, ['sku', 'available'])
    assert.deepEqual(config.tools[0].forbidden, ['stock.submit'])
    assert.equal(config.tools[0].serviceId, ref.serviceId)
    assert.equal(config.tools[0].toolVersion, ref.version)
    assert.deepEqual(config.skills, [{ id: 'reorder', version: 1 }])
    assert.equal((await ok('readResult', { serviceId: ref.serviceId, version: 1 })).state, 'published')
  })

  test('T69 | ' + backend + ' 预览后撤权和服务退役均无版本泄露，接手人不能代作者确认', async (t) => {
    const { f, read, update, assign, confirm, tool, original, ok } = await handoff(t, backend)
    const ticket = await assign('tool')
    const ref = await tool()
    const submitted = await f.ok(request, update(ticket, 'submit', { ref }), 'reader')
    const command = await confirm(submitted)
    await f.reject(404, 'NOT_VISIBLE', request, command, 'reader')
    const member = f.config.tenants[0].members.find((m) => m.actor === 'reader')
    const permissions = member.permissions
    member.permissions = permissions.filter((p) => p !== 'enterprise.tools.manage')
    await f.start()
    await f.reject(403, 'FORBIDDEN', resume, { dependencyId: ticket.dependencyId }, 'reader')
    const hidden = await read(ticket)
    assert.equal(hidden.check, 'unavailable')
    assert.ok(!hidden.result)
    await f.reject(403, 'FORBIDDEN', request, command)
    member.permissions = permissions
    await f.start()
    const version = await ok('readResult', { serviceId: ref.serviceId, version: ref.serviceVersion })
    await ok('retireService', {
      requestId: random(),
      serviceId: ref.serviceId,
      version: ref.serviceVersion,
      digest: version.digest,
    })
    const retired = await read(submitted)
    assert.equal(retired.check, 'unavailable')
    assert.ok(!retired.result)
    const outcome = await f.call(request, command)
    assert.ok([403, 404, 409].includes(outcome.status))
    assert.equal((await original()).revision, 1)
  })
}
