import { spawn } from 'node:child_process'
import { once } from 'node:events'
import { createServer } from 'node:http'
import { randomBytes } from 'node:crypto'
import { constants, copyFileSync, existsSync, mkdtempSync, renameSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { fileURLToPath } from 'node:url'
import assert from 'node:assert/strict'
import { DatabaseSync } from 'node:sqlite'

export const root = fileURLToPath(new URL('../../', import.meta.url))
export const products = ['ragflow', 'dify', 'fastgpt']
export const key = () => randomBytes(32).toString('hex')
export const backends = ['java']
export function user(tenant, tokenEnv, actor = 'operator', admin = true, read = true) {
  return { tenant, team: 'sales', actor, tokenEnv, admin, read }
}
export function mapping(tenant, provider, base, overrides = {}) {
  return {
    tenant,
    id: 'guide',
    provider,
    dataset: 'dataset-' + tenant,
    url: base,
    tokenEnv: 'SECRET_' + tenant.toUpperCase().replaceAll('-', '_'),
    namespace: 'test',
    owner: 'corp',
    scopes: ['scope-' + tenant],
    proof: 'revision1',
    expiresAt: Date.now() + 3600000,
    ...overrides,
  }
}
export function startup(backend, extra, directory) {
  assert.ok(['java', 'hono'].includes(backend), '未知后端')
  const hono = backend === 'hono'
  const jar = join(directory, 'mira-api-java.jar')
  if (!hono && !existsSync(jar)) {
    const built = join(root, 'apps/api-java/target/mira-api-java.jar')
    assert.ok(existsSync(built), '先执行 npm run platform:build:java')
    // Maven rewrites its output in place. Pin a private copy for this service and its restarts.
    copyFileSync(built, jar, constants.COPYFILE_EXCL | constants.COPYFILE_FICLONE)
  }
  const localJava = join(root, '.runtime/platform-java/bin/java')
  // Never pass deployment credentials, real directory sources or policies to a test service.
  const runtime = Object.fromEntries(
    ['HOME', 'LANG', 'LC_ALL', 'PATH', 'TMPDIR', 'TEMP', 'TMP', 'SystemRoot', 'JAVA_HOME', 'TZ']
      .filter((k) => process.env[k] !== undefined)
      .map((k) => [k, process.env[k]]),
  )
  const honoEntry = process.env.MIRA_TEST_DB03_RUN
    ? ['--conditions=mira-built', join(root, 'apps/api-hono/dist/bootstrap/main.js')]
    : [join(root, 'apps/api-hono/src/bootstrap/main.ts')]
  const child = spawn(
    hono ? process.execPath : existsSync(localJava) && !process.env.JAVA_HOME ? localJava : 'java',
    hono ? honoEntry : ['-jar', jar],
    {
      cwd: extra.MIRA_PLATFORM_ROOT ? directory : root,
      env: { ...runtime, ...extra, ...(hono ? { MIRA_HONO_PORT: extra.MIRA_PLATFORM_PORT ?? '0' } : {}) },
      stdio: ['ignore', 'pipe', 'pipe'],
    },
  )
  let messages = ''
  const closed = once(child, 'close')
  const ready = new Promise((resolve, reject) => {
    const timer = setTimeout(() => {
      child.kill('SIGTERM')
      reject(Error('Backend startup exceeded 30 seconds'))
    }, 30000)
    child.on('error', (e) => {
      clearTimeout(timer)
      reject(e)
    })
    child.on('close', (code) => {
      clearTimeout(timer)
      reject(Error('Backend exited ' + code + ': ' + messages.slice(-360)))
    })
    child.stderr.on('data', (b) => {
      messages += b
    })
    let banner = ''
    child.stdout.on('data', (b) => {
      banner += b
      const url = hono
        ? banner.match(/MIRA_HONO_LISTENING (http:\/\/127\.0\.0\.1:\d+)\r?\n/)
        : banner.match(/MIRA_PLATFORM_READY (http:\/\/127\.0\.0\.1:\d+)\r?\n/)
      if (url) {
        clearTimeout(timer)
        resolve(url[1])
      }
    })
  })
  return {
    pid: child.pid,
    ready,
    async close() {
      if (child.exitCode === null && child.signalCode === null) child.kill('SIGTERM')
      const force = setTimeout(() => child.kill('SIGKILL'), 8000)
      try {
        await closed
      } finally {
        clearTimeout(force)
      }
    },
  }
}

export async function knowledgeEndpoint(t) {
  const requests = []
  let provider
  const server = createServer(async (req, res) => {
    let body = ''
    for await (const part of req) body += part
    try {
      const parsed = req.method === 'GET' && !body ? null : JSON.parse(body)
      const record = { path: req.url, method: req.method, auth: req.headers.authorization, body: parsed }
      requests.push(record)
      const result = await provider(record)
      if (res.destroyed) return
      res.writeHead(result.status ?? 200, { 'Content-Type': 'application/json', ...result.headers })
      res.end(result.raw ?? JSON.stringify(result.response))
    } catch {
      res.writeHead(500)
      res.end()
    }
  })
  t.after(() => {
    server.closeAllConnections()
    server.close()
  })
  server.listen(0, '127.0.0.1')
  await once(server, 'listening')
  const upstream = 'http://127.0.0.1:' + server.address().port
  return {
    requests,
    upstream,
    setProvider(fn) {
      provider = fn
    },
  }
}

export async function fixture(t, backend) {
  assert.ok(backends.includes(backend), '当前只支持 Java')
  const dir = mkdtempSync(join(tmpdir(), 'mira-platform-'))
  const database = join(dir, 'control.db'),
    configFile = join(dir, 'config.json')
  let service, base
  const { requests, upstream, setProvider } = await knowledgeEndpoint(t)
  t.after(async () => {
    try {
      await service?.close()
    } finally {
      rmSync(dir, { recursive: true, force: true })
    }
  })
  const config = {
    version: 1,
    keyEnv: 'MIRA_TEST_DATA_KEY',
    timeoutMs: 2500,
    allowLoopback: true,
    actors: [],
    sources: [],
  }
  const env = {
    MIRA_PLATFORM_ROOT: root,
    MIRA_PLATFORM_PORT: '0',
    MIRA_PLATFORM_DB: database,
    MIRA_PLATFORM_CONFIG: configFile,
    MIRA_TEST_DATA_KEY: key(),
  }
  const save = () => {
    writeFileSync(configFile + '.new', JSON.stringify(config), { mode: 0o600 })
    renameSync(configFile + '.new', configFile)
  }
  async function stop() {
    await service?.close()
    service = undefined
  }
  async function start() {
    await stop()
    for (const { tokenEnv } of [...config.actors, ...config.sources]) env[tokenEnv] ??= key()
    save()
    service = startup(backend, env, dir)
    base = await service.ready
    return base
  }
  const call = async (name, body = {}, principal = 'ADMIN', raw = false) => {
    const headers = { 'Content-Type': 'application/json' }
    if (principal) headers.Authorization = 'Bearer ' + (env[principal] ?? principal)
    const path = name.startsWith('/') ? name : '/api/v1/knowledge/' + name
    const res = await fetch(base + path, {
      method: 'POST',
      body: raw ? body : JSON.stringify(body),
      headers,
      signal: AbortSignal.timeout(10000),
    })
    const response = await res.json()
    assert.equal(res.headers.get('cache-control'), 'no-store')
    return { status: res.status, body: response }
  }
  const ok = async (...args) => {
    const result = await call(...args)
    assert.equal(result.status, 200, args[0] + ' ' + JSON.stringify(result.body))
    return result.body
  }
  const reject = async (status, code, ...args) => {
    const result = await call(...args)
    assert.deepEqual(
      result,
      { status, body: { code } },
      args[0] + ' expected ' + code + ' got ' + JSON.stringify(result),
    )
  }
  return {
    config,
    requests,
    env,
    dir,
    database,
    upstream,
    start,
    stop,
    save,
    call,
    ok,
    reject,
    setProvider,
    async refuseStart(target = backend, patch = {}) {
      const next = startup(target, { ...env, ...patch }, dir)
      try {
        await assert.rejects(next.ready, /MIRA_PLATFORM_START_FAILED/)
      } finally {
        await next.close()
      }
    },
    sql(work, readOnly = true) {
      const db = new DatabaseSync(database, { readOnly })
      try {
        return work(db)
      } finally {
        db.close()
      }
    },
  }
}

export function hit(provider, dataset, content = '只读片段') {
  const doc = 'manual',
    id = 'part-1',
    title = '使用指南',
    score = 0.92
  switch (provider) {
    case 'ragflow':
      return {
        code: 0,
        data: {
          chunks: [
            {
              dataset_id: dataset,
              document_id: doc,
              id,
              document_keyword: title,
              content,
              similarity: score,
            },
          ],
        },
      }
    case 'dify':
      return {
        records: [
          {
            segment: { dataset_id: dataset, document_id: doc, id, document: { name: title }, content },
            score,
          },
        ],
      }
    case 'fastgpt':
      return {
        code: 200,
        data: {
          list: [
            {
              datasetId: dataset,
              collectionId: doc,
              id,
              sourceName: title,
              q: content,
              score: [{ type: 'embedding', value: score, index: 0 }],
            },
          ],
        },
      }
    default:
      throw Error('unexpected adapter')
  }
}
export function outbound(provider, dataset, query) {
  switch (provider) {
    case 'ragflow':
      return [
        '/api/v1/retrieval',
        { question: query, dataset_ids: [dataset], page_size: 4, page: 1, highlight: false },
      ]
    case 'dify':
      return ['/v1/datasets/' + dataset + '/retrieve', { query }]
    case 'fastgpt':
      return ['/api/core/dataset/search', { scope: { datasetIds: [dataset] }, query: { text: query } }]
  }
}
