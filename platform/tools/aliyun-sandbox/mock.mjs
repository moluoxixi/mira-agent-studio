// Local contract double only. No cloud credentials, network forwarding, command
// execution, filesystem mapping, or production environment registration.
import { createServer } from 'node:http'
import { once } from 'node:events'
import { randomUUID } from 'node:crypto'
import { createSidecar } from './sidecar.mjs'
import {
  ApiError,
  requireThat,
  newTeam,
  create,
  list,
  manage,
  expire,
  dataPlane,
  provision,
} from './state.mjs'

async function read(req, limit) {
  const parts = []
  let n = 0
  for await (const chunk of req) {
    n += chunk.length
    requireThat(n <= limit, 413, 'Request too large')
    parts.push(chunk)
  }
  return Buffer.concat(parts)
}
async function readJson(req) {
  const raw = await read(req, 128 * 1024)
  if (!raw.length) return {}
  requireThat(req.headers['content-type']?.split(';')[0].trim() === 'application/json', 415, 'Expected JSON')
  try {
    return JSON.parse(new TextDecoder('utf-8', { fatal: true }).decode(raw))
  } catch {
    throw new ApiError(400, 'Invalid JSON')
  }
}
async function readFile(req) {
  const raw = await read(req, 2 * 1024 * 1024)
  const content = req.headers['content-type'] ?? ''
  requireThat(
    !req.headers['content-encoding'] && !Object.keys(req.headers).some((k) => k.startsWith('x-metadata-')),
    415,
  )
  if (content === 'application/octet-stream') return raw
  requireThat(content.startsWith('multipart/form-data;'), 415, 'Expected an upload')
  try {
    const parts = await new Response(raw, { headers: { 'Content-Type': content } }).formData()
    const file = parts.get('file')
    requireThat(file instanceof Blob && [...parts.keys()].length === 1)
    return Buffer.from(await file.arrayBuffer())
  } catch {
    throw new ApiError(400, 'Expected one file')
  }
}
function send(res, [status, payload, headers = {}]) {
  const file = Buffer.isBuffer(payload)
  const body = payload === undefined ? Buffer.alloc(0) : file ? payload : Buffer.from(JSON.stringify(payload))
  res.writeHead(status, {
    ...headers,
    'Cache-Control': 'no-store',
    'X-Content-Type-Options': 'nosniff',
    'X-Mira-Mock': 'aliyun-sandbox',
    ...(status === 204
      ? {}
      : {
          'Content-Length': body.length,
          'Content-Type': file ? 'application/octet-stream' : 'application/json; charset=utf-8',
        }),
  })
  res.end(body)
}
export async function startSandboxMock({ port = 0, now = Date.now, teams = 1, drop } = {}) {
  requireThat(Number.isInteger(teams) && teams >= 1 && teams <= 8)
  requireThat(Number.isInteger(port) && port >= 0 && port <= 65535)
  const keys = Array.from({ length: teams }, () => 'mira-mock-' + randomUUID())
  const scopes = keys.map(() => newTeam())
  let apiUrl
  async function route(req) {
    requireThat(
      req.headers.host === new URL(apiUrl).host && (!req.headers.origin || req.headers.origin === apiUrl),
      403,
      'Loopback only',
    )
    const url = new URL(req.url, apiUrl)
    requireThat(url.origin === apiUrl)
    const { pathname, searchParams } = url
    const method = req.method
    if (pathname === '/' && method === 'GET')
      return [200, { mode: 'mock', provider: 'aliyun', cloud: false, execution: false }]
    if (pathname === '/health' || pathname === '/files') {
      const health = pathname === '/health'
      requireThat(method === 'GET' || (!health && method === 'POST'), 405)
      if (!health) requireThat(searchParams.getAll('path').length === 1)
      const bytes = method === 'POST' ? await readFile(req) : undefined
      const at = now()
      for (const t of scopes) expire(t, at)
      return dataPlane(scopes, req.headers, health, searchParams.get('path'), bytes, at)
    }
    const team = scopes[keys.indexOf(req.headers['x-api-key'])]
    requireThat(team, 401, 'A local mock API key is required')
    const data = method === 'POST' ? await readJson(req) : {}
    const at = now()
    expire(team, at)
    const v2 = pathname.startsWith('/v2/')
    if (pathname === '/v2/sandboxes' || pathname === '/sandboxes') {
      if (method === 'GET') return list(team, searchParams, at, v2)
      requireThat(method === 'POST' && !url.search, 400, 'Invalid create')
      return create(team, data, at, v2)
    }
    const match = pathname.match(/^\/(?:v2\/)?sandboxes\/([^/]+)(?:\/([^/]+))?$/)
    requireThat(match && (!v2 || match[2] === 'connect'), 501, 'Outside mock coverage')
    requireThat(!url.search)
    const [, sandboxID, action] = match
    requireThat(
      action
        ? method === 'POST' && ['timeout', 'pause', 'connect', 'fc-volume-mounts'].includes(action)
        : method === 'GET' || method === 'DELETE',
      501,
      'Outside mock coverage',
    )
    return manage(team, sandboxID, action ?? method, data, at)
  }
  const server = createServer({ headersTimeout: 10000, requestTimeout: 15000 }, async (req, res) => {
    try {
      const result = await route(req)
      if (drop?.(req.method, req.url, result[0])) return res.destroy()
      send(res, result)
    } catch (e) {
      const { code, message } = e instanceof ApiError ? e : new ApiError(500, 'Local sandbox mock failed')
      send(res, [code, { code, message }])
    }
  })
  server.listen(port, '127.0.0.1')
  await once(server, 'listening')
  apiUrl = 'http://127.0.0.1:' + server.address().port
  return {
    apiUrl,
    keys,
    clients: scopes.map((scope) => scope.id),
    sidecar: (team) => createSidecar(scopes[team], apiUrl, keys[team], now),
    provision: (team, metadata, binding, version) => provision(scopes[team], metadata, binding, version),
    close: () =>
      new Promise((ok, fail) => {
        server.close((e) => (e ? fail(e) : ok()))
        server.closeIdleConnections()
      }),
  }
}
