import assert from 'node:assert/strict'
import { createServer } from 'node:http'
import { once } from 'node:events'
import { spawn } from 'node:child_process'
import { randomBytes } from 'node:crypto'
import { mkdirSync } from 'node:fs'
import { join } from 'node:path'
import { fileURLToPath } from 'node:url'

const keys = new WeakMap()
function nodeConfig(f, node = 'node') {
  if (!keys.has(f)) keys.set(f, randomBytes(32).toString('hex'))
  const directory = join(f.dir, node)
  const vault = join(f.dir, 'vault')
  const compute = join(f.dir, 'compute')
  mkdirSync(directory, { recursive: true, mode: 0o700 })
  mkdirSync(vault, { recursive: true, mode: 0o700 })
  mkdirSync(compute, { recursive: true, mode: 0o700 })
  return { base: f.base, headers: f.headers(node), directory, vault, compute, key: keys.get(f) }
}

export function runNode(
  f,
  node = 'node',
  jobId,
  sidecar,
  destroyAfter = false,
  { onSpawn, cleanup, reclaim, advanceClock, wallClock } = {},
) {
  const entry = process.env.MIRA_TEST_DB03_RUN
    ? ['--conditions=mira-built', fileURLToPath(new URL('../../apps/executor/dist/main.js', import.meta.url))]
    : [fileURLToPath(new URL('../../apps/executor/src/main.ts', import.meta.url))]
  if (advanceClock) entry.unshift('--import', new URL('./db03-runtime-clock.mjs', import.meta.url).href)
  return new Promise((resolve, reject) => {
    const child = spawn(process.execPath, [...entry, '--db03-once'], {
      env: { HOME: f.dir, TMPDIR: f.dir },
      stdio: sidecar || advanceClock ? ['pipe', 'pipe', 'pipe', 'ipc'] : 'pipe',
      timeout: wallClock ? 1230000 : 60000,
    })
    let out = '',
      err = ''
    child.stdout.on('data', (chunk) => {
      out += chunk
    })
    child.stderr.on('data', (chunk) => {
      err += chunk
    })
    child.on('error', reject)
    child.on('close', (code) => {
      if (code !== 0) return reject(new Error('executor failed ' + code + ' ' + err.slice(0, 240)))
      try {
        resolve(JSON.parse(out))
      } catch (error) {
        reject(error)
      }
    })
    if (sidecar)
      child.on('message', async (message) => {
        try {
          const result = await sidecar.handle(message)
          if (child.connected) child.send({ id: message.id, result })
        } catch {
          if (child.connected) child.send({ id: message.id, failed: true })
        }
      })
    onSpawn?.(child)
    child.stdin.end(
      JSON.stringify({
        ...nodeConfig(f, node),
        jobId,
        mockAliyun: sidecar?.profile,
        destroyAfter,
        cleanup,
        reclaim,
      }),
    )
  })
}

export async function queueTestRun(f, suiteId, sessionId, question, privateNote, idleDestroySeconds = 0) {
  const runtime = '/api/v1/runtime/'
  const suite = (await f.ok(runtime + 'catalog', {})).suites.find((row) => row.suiteId === suiteId)
  if (suite.revision === 0)
    await f.ok(runtime + 'configure', {
      requestId: 'configure-' + suiteId,
      suiteId,
      expectedRevision: 0,
      timeoutSeconds: 1200,
      saveReserveSeconds: 60,
      idleDestroySeconds,
    })
  const { jobId } = await f.ok(runtime + 'enqueue', {
    requestId: randomBytes(16).toString('hex'),
    suiteId,
    expectedRevision: 1,
    sessionId,
    question,
    privateNote,
  })
  return jobId
}

export async function runtimeFaults(t, f, { reject, drop }) {
  const origin = f.base
  assert.match(origin, /^http:\/\/127\.0\.0\.1:\d+$/)
  const headers = f.headers('node')
  const proxy = createServer(async (req, res) => {
    if (
      req.method !== 'POST' ||
      req.headers.authorization !== headers.Authorization ||
      !/^\/api\/v1\/runtime\/[a-z]+$/.test(req.url)
    )
      return res.writeHead(403).end()
    let body = ''
    for await (const part of req) body += part
    const op = req.url.slice('/api/v1/runtime/'.length)
    const payload = JSON.parse(body)
    if (reject?.(op, payload))
      return res
        .writeHead(409, { 'Cache-Control': 'no-store', 'Content-Type': 'application/json' })
        .end('{"code":"RUNTIME_STATE_CONFLICT"}')
    const reply = await fetch(origin + req.url, {
      method: 'POST',
      headers,
      body,
      redirect: 'error',
      signal: AbortSignal.timeout(12000),
    })
    const result = await reply.text()
    if (reply.ok && (await drop?.(op, payload, res))) return res.destroy()
    return res
      .writeHead(reply.status, { 'Cache-Control': 'no-store', 'Content-Type': 'application/json' })
      .end(result)
  })
  proxy.listen(0, '127.0.0.1')
  await once(proxy, 'listening')
  t.after(() => {
    proxy.close()
    proxy.closeAllConnections()
  })
  const local = { ...f, base: 'http://127.0.0.1:' + proxy.address().port }
  // The proxy changes only delivery. Both worker processes must use this installation's storage key.
  keys.set(local, nodeConfig(f).key)
  return local
}
