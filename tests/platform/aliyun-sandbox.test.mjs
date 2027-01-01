import test from 'node:test'
import assert from 'node:assert/strict'
import { spawn } from 'node:child_process'
import { once } from 'node:events'
import { mkdtempSync, readdirSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { startSandboxMock } from '../../tools/deploy/aliyun-sandbox/mock.mjs'

test('阿里云模拟 | 从 npm 中断本地服务后清除本次临时配置', { timeout: 15000 }, async (t) => {
  const dir = mkdtempSync(join(tmpdir(), 'mira-mock-cli-'))
  const child = spawn('npm', ['run', '--silent', 'platform:mock:aliyun', '--', '0', dir], {
    detached: true,
    stdio: ['ignore', 'pipe', 'inherit'],
  })
  const closed = once(child, 'close')
  t.after(async () => {
    if (child.pid && child.exitCode === null && child.signalCode === null) process.kill(-child.pid, 'SIGTERM')
    await closed
    rmSync(dir, { recursive: true, force: true })
  })
  let output = ''
  for await (const chunk of child.stdout) {
    output += chunk
    if (!output.includes('/client.json\n')) continue
    assert.equal(readdirSync(dir).length, 1)
    process.kill(-child.pid, 'SIGINT')
    await closed
    assert.deepEqual(readdirSync(dir), [])
    return
  }
  assert.fail('本地模拟服务未就绪')
})

async function fixture(t) {
  let time = Date.now()
  const mock = await startSandboxMock({ now: () => time, teams: 2 })
  t.after(() => mock.close())
  const api = async (path, status = 200, body, options = {}) => {
    const r = await fetch(mock.apiUrl + path, {
      method: options.method ?? (body ? 'POST' : 'GET'),
      headers: {
        'X-API-Key': mock.keys[options.team ?? 0],
        'Content-Type': 'application/json',
        ...options.headers,
      },
      body: body && JSON.stringify(body),
      redirect: 'error',
    })
    assert.equal(r.headers.get('x-mira-mock'), 'aliyun-sandbox')
    assert.equal(r.status, status, path + ' expected ' + status + ' received ' + r.status)
    if (status === 204) {
      assert.equal(await r.text(), '')
      return
    }
    const result = await r.json()
    if (!r.ok) {
      assert.equal(result.code, status)
      assert.equal(typeof result.message, 'string')
    }
    if (Array.isArray(result)) return { items: result, next: r.headers.get('x-next-token') }
    return result
  }
  const create = (fields = {}, status = 201, options) =>
    api('/v2/sandboxes', status, { templateID: 'code-interpreter-v1', ...fields }, options)
  const file = async (box, path, status, content, opts = {}) => {
    const r = await fetch(mock.apiUrl + '/files?' + new URLSearchParams({ path }), {
      method: content === undefined ? 'GET' : 'POST',
      body: content,
      headers: {
        'E2b-Sandbox-Id': box.sandboxID,
        'X-Access-Token': box.envdAccessToken,
        'Content-Type': 'application/octet-stream',
        ...opts,
      },
    })
    assert.equal(r.status, status, path)
    if (r.ok) return content === undefined ? Buffer.from(await r.arrayBuffer()) : r.json()
  }
  return { mock, api, create, file, advance: (ms) => (time += ms) }
}
const mount = { name: 'mira-session', path: '/mnt/session' }
const extra = { name: 'mira-session', path: '/data/extra' }

test('阿里云模拟 | Key 绑定 Team，按元数据逐页查实例，重复创建不去重', async (t) => {
  const { api, create } = await fixture(t)
  await api('/v2/sandboxes', 401, undefined, { headers: { 'X-API-Key': 'not-a-key' } })
  await api('/v2/sandboxes', 403, undefined, { headers: { Origin: 'https://elsewhere.invalid' } })
  const opts = { headers: { 'Idempotency-Key': 'same-operation' } }
  const fields = { metadata: { operation: 'attempt1', actor: '林悦' }, envVars: { HIDDEN: 'not-for-output' } }
  const a = await create(fields, 201, opts),
    b = await create(fields, 201, opts)
  assert.notEqual(a.sandboxID, b.sandboxID)
  await create({ metadata: { operation: 'other' } })
  const most = '/v2/sandboxes?limit=1&metadata=' + encodeURIComponent('operation=attempt1')
  const page = await api(most)
  assert.ok(page.next)
  assert.equal(page.items.length, 1)
  const more = await api(most + '&nextToken=' + encodeURIComponent(page.next))
  assert.equal(more.next, null)
  assert.deepEqual(
    new Set([...page.items, ...more.items].map((v) => v.sandboxID)),
    new Set([a.sandboxID, b.sandboxID]),
  )
  assert.doesNotMatch(JSON.stringify(page), /not-for-output|accessToken/i)
  for (const field of ['network', 'allowInternetAccess', 'lifecycle', 'volumeMounts'])
    assert.equal(Object.hasOwn(page.items[0], field), false, field)
  const privateBox = await create({ network: { allowPublicTraffic: false }, allow_internet_access: false })
  const details = await api('/sandboxes/' + privateBox.sandboxID)
  assert.equal(details.network.allowPublicTraffic, false)
  assert.equal(details.allowInternetAccess, false)
  assert.deepEqual(details.lifecycle, { onTimeout: 'kill', autoResume: false })
  assert.equal((await api('/sandboxes/' + a.sandboxID)).network.allowPublicTraffic, true)
  await create({ network: { allowPublicTraffic: 'false' } }, 400)
  assert.equal((await api('/v2/sandboxes', 200, undefined, { team: 1 })).items.length, 0)
  await api('/sandboxes/' + a.sandboxID, 404, undefined, { team: 1 })
  await api(most + '&nextToken=' + encodeURIComponent(page.next), 400, undefined, { team: 1 })
  for (const unsupported of ['order=asc', 'template=base', 'startedAfter=2025-01-01', 'state=destroyed'])
    await api('/v2/sandboxes?' + unsupported, 400)
  await api('/v3/templates', 501, {})
  await create({ templateID: 'nonexistent' }, 404)
})

test('阿里云模拟 | 暂停与恢复保留实例号，连接续期，终止和超时销毁不得复活', async (t) => {
  const { api, create, advance } = await fixture(t)
  const box = await create({ timeout: 10, autoPause: true, autoResume: { enabled: false } })
  const path = '/sandboxes/' + box.sandboxID
  assert.equal((await api(path)).state, 'running')
  await api(path + '/pause', 204, {})
  await api(path + '/pause', 409, {})
  assert.equal('pauseMode' in (await api(path)), false)
  await api('/v2' + path + '/connect', 400, { memory: false, timeout: 5 })
  assert.equal((await api(path)).state, 'paused')
  assert.equal((await api('/v2' + path + '/connect', 201, { timeout: 5 })).sandboxID, box.sandboxID)
  await api('/v2' + path + '/connect', 200, { timeout: 10 })
  advance(9000)
  assert.equal((await api(path)).state, 'running')
  await api(path + '/timeout', 204, { timeout: 5 })
  advance(5000)
  assert.equal((await api(path)).state, 'paused')
  assert.equal((await api('/v2/sandboxes?state=paused')).items.length, 1)
  advance(7 * 86400000)
  await api(path, 404)
  const a = await create({ timeout: 1 })
  advance(1000)
  await api('/sandboxes/' + a.sandboxID, 404)
  const b = await create()
  await api('/sandboxes/' + b.sandboxID, 204, undefined, { method: 'DELETE' })
  await api('/v2/sandboxes/' + b.sandboxID + '/connect', 404, { timeout: 20 })
  await api('/sandboxes/' + b.sandboxID, 404, undefined, { method: 'DELETE' })
  await create({ timeout: 0 }, 400)
  await create({ timeout: 86401 }, 400)
  await create({ autoPause: true, autoPauseMemory: false }, 400)
})

test('阿里云模拟 | 创建和追加挂载使用各自的请求体，拒绝覆盖、重叠和越界目录', async (t) => {
  const { api, create } = await fixture(t)
  const box = await create({ volumeMounts: [mount] })
  const path = '/sandboxes/' + box.sandboxID
  const add = path + '/fc-volume-mounts'
  await api(add, 400, { volumeMounts: [extra] })
  await api(add, 204, { namedVolumeMounts: [extra] })
  for (const p of [
    '/',
    '../x',
    '/mnt/session',
    '/mnt/session/tmp',
    '/mnt',
    '/data/../a',
    '/data/.hidden',
    '/dev/shm/mira',
    '/var/tmp',
    '/opt/bin',
    '/tmp/ok/',
    '/data//two',
    '/home/test ',
  ]) {
    await api(add, 400, { namedVolumeMounts: [{ ...mount, path: p }] })
  }
  await api(add, 400, { namedVolumeMounts: [{ ...extra, path: '/data/first' }, extra] })
  assert.deepEqual((await api(path)).volumeMounts, [mount, extra])
  await api(add, 204, { namedVolumeMounts: ['a', 'b', 'c'].map((k) => ({ ...mount, path: '/mnt/' + k })) })
  await api(add, 400, { namedVolumeMounts: [{ ...mount, path: '/mnt/six' }] })
  await api(add, 404, { namedVolumeMounts: [{ ...mount, path: '/tmp/a', name: 'unknown' }] })
  await api(path + '/pause', 204, {})
  await api(add, 409, { namedVolumeMounts: [extra] })
})

test('阿里云模拟 | 追加挂载不能盖住本地会话文件或把已有文件当作挂载目录', async (t) => {
  const { api, create, file } = await fixture(t)
  const box = await create()
  const endpoint = '/sandboxes/' + box.sandboxID
  const local = mount.path + '/draft'
  await file(box, local, 200, 'local session')
  for (const path of [mount.path, local, local + '/nested']) {
    await api(endpoint + '/fc-volume-mounts', 400, { namedVolumeMounts: [extra, { ...mount, path }] })
    assert.deepEqual((await api(endpoint)).volumeMounts, [])
    assert.equal((await file(box, local, 200)).toString(), 'local session')
  }
  await api(endpoint + '/fc-volume-mounts', 204, { namedVolumeMounts: [extra] })
  await file(box, extra.path + '/draft', 404)
})

test('阿里云模拟 | 活跃上限按累计时间检查，暂停后重新计算，停止后不能靠自动恢复复活', async (t) => {
  const { api, create, file, advance } = await fixture(t)
  const box = await create({ timeout: 86400, autoPause: true, autoResume: { enabled: true } })
  const endpoint = '/sandboxes/' + box.sandboxID
  advance(86_399_000)
  const first = await api(endpoint)
  await api(endpoint + '/timeout', 400, { timeout: 2 })
  assert.equal((await api(endpoint)).endAt, first.endAt)
  advance(1000)
  assert.equal((await api(endpoint)).state, 'paused')
  await file(box, '/tmp/resume', 200, 'resume')
  await api(endpoint + '/timeout', 204, { timeout: 86400 })
  await api(endpoint, 204, undefined, { method: 'DELETE' })
  await file(box, '/tmp/resume', 404)
})

test('阿里云模拟 | 只保留外挂卷内的字节，终止使旧地址和旧令牌失效，跨 Team 隔离', async (t) => {
  const { file, api, create } = await fixture(t)
  const first = await create({ volumeMounts: [mount] })
  const data = Buffer.from([0, 1, 2, 255])
  const checkpoint = mount.path + '/checkpoint'
  await file(first, checkpoint, 200, data)
  await file(first, '/tmp/transient', 200, 'gone')
  await file(first, '/mnt/session/../../test', 400, 'escape')
  await api('/sandboxes/' + first.sandboxID, 204, undefined, { method: 'DELETE' })
  await file(first, checkpoint, 404, 'stale')
  const second = await create({ volumeMounts: [extra], autoPause: true, autoResume: { enabled: true } })
  assert.notEqual(first.sandboxID, second.sandboxID)
  await file(second, '/tmp/transient', 404)
  await file(second, extra.path + '/checkpoint', 401, 'bad', { 'X-Access-Token': first.envdAccessToken })
  await api('/sandboxes/' + second.sandboxID + '/pause', 204, {})
  assert.deepEqual(await file(second, extra.path + '/checkpoint', 200), data)
  assert.equal((await api('/sandboxes/' + second.sandboxID)).state, 'running')
  const other = await create({ volumeMounts: [mount] }, 201, { team: 1 })
  await file(other, checkpoint, 404)
})

test('阿里云模拟 | 创建成功后连接中断，先按操作标记查找唯一匹配，歧义或查不到都不再次创建', async (t) => {
  const { create, mock, api } = await fixture(t)
  const { openTrial } = await import('../../tools/deploy/aliyun-sandbox/trial.mjs')
  const config = { apiUrl: mock.apiUrl, apiKey: mock.keys[0] }
  assert.throws(() => openTrial({ ...config, apiUrl: 'https://api.invalid' }))
  assert.throws(() => openTrial({ ...config, apiKey: 'real-key-not-allowed' }))
  let issued = 0,
    drop = true
  const intercepted = async (url, init) => {
    if (init.method === 'POST' && url.endsWith('/v2/sandboxes')) {
      issued++
      if (!drop) {
        const response = await fetch(url, init)
        await response.arrayBuffer()
      }
      throw Error('connection lost')
    }
    return fetch(url, init)
  }
  const req = { runId: 'run1', instanceId: 'instance1', workspaceId: 'space1' }
  const trial = openTrial(config, intercepted)
  await assert.rejects(trial.create(req), /NO_CONFIRMED_INSTANCE/)
  await assert.rejects(trial.recover(req), /NO_CONFIRMED_INSTANCE/)
  assert.equal(issued, 1)
  const accepted = { ...req, runId: 'run2', instanceId: 'instance2' }
  drop = false
  const box = await trial.create(accepted)
  const recovered = await openTrial(config, intercepted).recover(accepted)
  assert.equal(recovered.sandboxID, box.sandboxID)
  assert.equal(issued, 2)
  const info = await api('/sandboxes/' + box.sandboxID)
  await create({ metadata: info.metadata })
  await assert.rejects(trial.recover(accepted), /MULTIPLE_INSTANCES/)
  assert.equal(issued, 2)
})

test('阿里云模拟 | 恢复查空也不能改为重发创建，卷访问与工作区及已核对实例绑定', async (t) => {
  const { mock, api } = await fixture(t)
  const { openTrial } = await import('../../tools/deploy/aliyun-sandbox/trial.mjs')
  const trial = openTrial({ apiUrl: mock.apiUrl, apiKey: mock.keys[0] })
  const req = { runId: 'uncertain', instanceId: 'pending', workspaceId: 'a' }
  await assert.rejects(trial.recover(req), /NO_CONFIRMED_INSTANCE/)
  await assert.rejects(trial.create(req), /USE_RECOVERY_ONLY/)
  assert.equal((await api('/v2/sandboxes')).items.length, 0)
  const a = await trial.create({ ...req, runId: 'first', instanceId: 'one' })
  const b = await trial.create({ runId: 'second', instanceId: 'two', workspaceId: 'b' })
  const first = Buffer.from('round-one')
  await trial.save(a, 'a', 'v1', first)
  await assert.rejects(trial.read(b, 'a', 'v1'), /WORKSPACE_MISMATCH/)
  await assert.rejects(trial.save(a, 'b', 'v2', first), /WORKSPACE_MISMATCH/)
  await assert.rejects(trial.read({ ...a }, 'a', 'v1'), /UNVERIFIED_INSTANCE/)
  await assert.rejects(trial.terminate({ ...b }), /UNVERIFIED_INSTANCE/)
  await assert.rejects(trial.save(a, 'a', 'v1', Buffer.from('edited')), /CANDIDATE_NOT_EMPTY/)
  assert.deepEqual(await trial.read(a, 'a', 'v1'), first)
  await trial.terminate(a)
  await trial.terminate(b)
})

test('SA05–08/26/28 · a separate AgenticFS witness verifies both directions, stale channels cannot read reused compute', async (t) => {
  const { openAliyun, agenticMetadata } = await import('@mira/executor/runner/aliyun')
  let at = 1000,
    epoch = 1
  const cloud = await startSandboxMock({ now: () => at, teams: 2 })
  t.after(() => cloud.close())
  const account = {
    apiUrl: cloud.apiUrl,
    apiKey: cloud.keys[0],
    clientID: cloud.clients[0],
    region: 'cn-test',
    account: 'scope',
    templateID: 'template-aliyun',
  }
  const mount = {
    role: 'acs:ram::1234567890123456:role/agent-one',
    storage: {
      userID: 65532,
      groupID: 65532,
      mountPoints: [{ serverAddr: 'example.nas.invalid:/s-1', mountDir: '/mnt/mira' }],
    },
    vpc: { vpcId: 'vpc-1', securityGroupId: 'sg-1', vSwitchIds: ['vsw-1'] },
  }
  const binding = 'a'.repeat(64)
  const intent = { requestId: 'request-a', binding, timeoutSeconds: 1200, deadline: 1201000, mount }
  const store = cloud.provision(0, agenticMetadata(mount), binding, 1)
  const other = cloud.provision(1, agenticMetadata(mount), binding, 1)
  const calls = []
  const opts = (version) => ({
    now: () => at,
    authorize: () => epoch === version,
    send: async (url, init) => {
      calls.push(init.method + ' ' + new URL(url).pathname)
      return fetch(url, init)
    },
  })
  const first = openAliyun(account, intent, opts(1))
  const box = await first.create()
  assert.ok(box)
  const key = 'workspace/库存.xlsx'
  await assert.rejects(first.read(key))
  assert.equal(await first.prove(other, 1), false)
  assert.equal(await first.prove(store, 2), false)
  const beforeProbe = calls.length
  for (const field of ['userID', 'groupID']) {
    const metadata = agenticMetadata({ ...mount, storage: { ...mount.storage, [field]: 65531 } })
    assert.equal(await first.prove({ ...store, metadata }, 1), false)
  }
  assert.equal(calls.length, beforeProbe)
  assert.equal(await first.prove({ ...store, read: async () => Buffer.alloc(0) }, 1), false)
  assert.equal(await first.prove(store, 1), true)
  await first.write(key, Buffer.from('v1'))
  assert.equal((await store.read(key)).toString(), 'v1')
  assert.equal(await other.read(key), undefined)
  for (const path of ['../archive', '/mnt/mira/workspace/x', 'workspace/../harness/s', 'workspace//y'])
    await assert.rejects(first.write(path, Buffer.from('x')))
  at += 420000
  epoch++
  const next = openAliyun(account, intent, opts(2))
  const found = await next.reconcile()
  assert.deepEqual(found, box)
  assert.equal(calls.filter((s) => s.endsWith('/connect')).length, 0)
  assert.deepEqual(await next.connect(found), box)
  assert.equal(await next.prove(store, 1), true)
  assert.equal((await next.read(key)).toString(), 'v1')
  await assert.rejects(first.read(key))
  await assert.rejects(first.write(key, Buffer.from('old')))
  assert.equal(await first.release(box), 'pending')
  assert.equal(await next.release(box), 'accepted')
  assert.equal(await next.release(box), 'accepted')
  await assert.rejects(next.read(key))
  assert.equal((await store.read(key)).toString(), 'v1')
  assert.equal(calls.filter((s) => s.startsWith('DELETE')).length, 1)
  assert.equal(calls.filter((s) => s.endsWith('/connect')).length, 1)
  assert.equal(calls.filter((s) => s === 'POST /v2/sandboxes').length, 1)
  assert.equal(
    calls.some((s) => /\/(pause|timeout)$/.test(s)),
    false,
  )
})

test('SA26/41 · unknown or extended connect and lost delete never give execution or an inferred release', async (t) => {
  for (const fault of ['extended', 'connect', 'delete']) {
    let time = 1000,
      calls = 0
    const cloud = await startSandboxMock({ now: () => time })
    t.after(() => cloud.close())
    const account = {
      apiUrl: cloud.apiUrl,
      apiKey: cloud.keys[0],
      clientID: cloud.clients[0],
      account: 'scope',
      region: 'cn-test',
      templateID: 'template-aliyun',
    }
    const { openAliyun } = await import('@mira/executor/runner/aliyun')
    const plan = { requestId: 'one', binding: 'b'.repeat(64), timeoutSeconds: 60, deadline: 61000 }
    const opts = { now: () => time, authorize: () => true }
    const created = await openAliyun(account, plan, opts).create()
    assert.ok(created)
    const next = openAliyun(account, plan, {
      ...opts,
      send: async (url, init) => {
        if (init.method !== 'GET') {
          calls++
          if (fault === 'extended') time += 2000
          else {
            const result = await fetch(url, init)
            await result.arrayBuffer()
            throw Error('response lost')
          }
        }
        return fetch(url, init)
      },
    })
    for (let i = 0; i < 2; i++) {
      if (fault === 'delete') assert.equal(await next.release(created), 'pending')
      else assert.equal(await next.connect(created), undefined)
      await assert.rejects(next.read('workspace/file'))
    }
    assert.equal(calls, 1)
  }
})
