// Deliberately refuses cloud hosts and credentials. No real endpoint fallback.
import assert from 'node:assert/strict'
const mount = { name: 'mira-session', path: '/mnt/session' }
const resource = (value) => {
  assert.equal(typeof value, 'string')
  assert.match(value, /^[\w-]{1,128}$/)
  return value
}
function labels({ runId, instanceId, workspaceId }) {
  return { run: resource(runId), instance: resource(instanceId), workspace: resource(workspaceId) }
}
export function openTrial({ apiUrl, apiKey, templateID = 'code-interpreter-v1' }, request = fetch) {
  assert.match(apiUrl, /^http:\/\/127\.0\.0\.1:[1-9][0-9]{0,4}$/)
  assert.equal(new URL(apiUrl).origin, apiUrl)
  if (!/^mira-mock-[a-f0-9-]{36}$/.test(apiKey)) throw Error('MOCK_KEY_REQUIRED')
  assert.ok(['code-interpreter-v1', 'template-aliyun'].includes(templateID))
  const visited = new Set()
  const workspaces = new WeakMap()
  function remember(box, metadata) {
    assert.match(box.envdAccessToken, /^mock-envd-[a-f0-9]{32}$/)
    workspaces.set(box, metadata.workspace)
    return Object.freeze(box)
  }
  // An object copied from a response or issued to another client has not
  // been verified by this client. A restarted client must call recover().
  function owned(box, workspace) {
    if (!workspaces.has(box)) throw Error('UNVERIFIED_INSTANCE')
    if (workspace !== workspaces.get(box)) throw Error('WORKSPACE_MISMATCH')
  }
  async function send(path, method, headers, body) {
    const r = await request(apiUrl + path, {
      method,
      body,
      headers,
      redirect: 'error',
      credentials: 'omit',
      signal: AbortSignal.timeout(4000),
    })
    assert.equal(r.headers.get('x-mira-mock'), 'aliyun-sandbox', 'NOT_LOCAL_MOCK')
    return r
  }
  async function api(path, expected, method = 'GET', body) {
    const r = await send(
      path,
      method,
      { 'X-API-Key': apiKey, 'Content-Type': 'application/json' },
      body ? JSON.stringify(body) : undefined,
    )
    if (r.status !== expected) throw Error('MOCK_API_' + r.status)
    if (expected === 204) return
    const data = await r.json()
    return Array.isArray(data) ? { data, next: r.headers.get('x-next-token') } : data
  }
  const info = (box) => api('/sandboxes/' + resource(box.sandboxID), 200)
  async function verify(id, metadata) {
    const result = await info({ sandboxID: id })
    assert.equal(result.sandboxID, id)
    assert.equal(result.templateID, templateID)
    assert.deepEqual(result.metadata, metadata)
    assert.deepEqual(result.volumeMounts, [mount])
    assert.equal(result.allowInternetAccess, false)
    assert.equal(result.state, 'running')
  }
  async function find(metadata) {
    const search = new URLSearchParams({ metadata: new URLSearchParams(metadata).toString(), limit: '50' })
    let found
    for (let page = 0; page < 4; page++) {
      const { data, next } = await api('/v2/sandboxes?' + search, 200)
      for (const row of data) {
        assert.deepEqual(row.metadata, metadata)
        if (found) throw Error('MULTIPLE_INSTANCES')
        found = resource(row.sandboxID)
      }
      if (!next) return found
      search.set('nextToken', next)
    }
    throw Error('INCOMPLETE_LIST')
  }
  async function connect(id, metadata) {
    if (!id) throw Error('NO_CONFIRMED_INSTANCE')
    await verify(id, metadata)
    const box = await api('/v2/sandboxes/' + id + '/connect', 200, 'POST', { timeout: 300 })
    assert.equal(box.sandboxID, id)
    await verify(id, metadata)
    return remember(box, metadata)
  }
  async function recover(ticket) {
    const metadata = labels(ticket)
    visited.add(JSON.stringify(metadata))
    return connect(await find(metadata), metadata)
  }
  async function create(ticket) {
    const metadata = labels(ticket)
    const marker = JSON.stringify(metadata)
    assert.ok(!visited.has(marker), 'USE_RECOVERY_ONLY')
    visited.add(marker)
    const found = await find(metadata)
    if (found) return connect(found, metadata)
    let box
    try {
      box = await api('/v2/sandboxes', 201, 'POST', {
        templateID,
        metadata,
        volumeMounts: [mount],
        timeout: 300,
        allow_internet_access: false,
      })
    } catch {
      // An unknown outcome is never permission to resubmit a billable request.
      return recover(ticket)
    }
    await verify(box.sandboxID, metadata)
    return remember(box, metadata)
  }
  const credentials = (box) => ({
    'X-Access-Token': box.envdAccessToken,
    'E2b-Sandbox-Id': resource(box.sandboxID),
    'Content-Type': 'application/octet-stream',
  })
  const file = (workspace, copy) =>
    '/files?' +
    new URLSearchParams({ path: mount.path + '/' + resource(workspace) + '/' + resource(copy) + '.snapshot' })
  async function read(box, workspace, copy) {
    owned(box, workspace)
    const r = await send(file(workspace, copy), 'GET', credentials(box))
    if (r.status !== 200) throw Error('VOLUME_READ_' + r.status)
    return Buffer.from(await r.arrayBuffer())
  }
  async function save(box, workspace, copy, bytes) {
    owned(box, workspace)
    const target = file(workspace, copy)
    const prior = await send(target, 'GET', credentials(box))
    if (prior.status !== 404) {
      await prior.body?.cancel()
      throw Error('CANDIDATE_NOT_EMPTY')
    }
    const r = await send(target, 'POST', credentials(box), bytes)
    await r.arrayBuffer()
    if (r.status !== 200) throw Error('VOLUME_WRITE_' + r.status)
    assert.ok(Buffer.from(bytes).equals(await read(box, workspace, copy)), 'VOLUME_MISMATCH')
  }
  async function terminate(box) {
    if (!workspaces.has(box)) throw Error('UNVERIFIED_INSTANCE')
    const path = '/sandboxes/' + resource(box.sandboxID)
    await api(path, 204, 'DELETE')
    await api(path, 404)
    const health = await send('/health', 'GET', credentials(box))
    await health.arrayBuffer()
    assert.equal(health.status, 502)
  }
  return { create, recover, save, read, terminate }
}
