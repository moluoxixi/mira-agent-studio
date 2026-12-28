import { spawn } from 'node:child_process'
import { once } from 'node:events'
import { createServer } from 'node:http'
import { randomBytes } from 'node:crypto'
import { constants, copyFileSync, existsSync } from 'node:fs'
import { join } from 'node:path'
import { fileURLToPath } from 'node:url'
import assert from 'node:assert/strict'

export const root = fileURLToPath(new URL('../../', import.meta.url))
export const products = ['ragflow', 'dify', 'fastgpt']
export const key = () => randomBytes(32).toString('hex')
export function startup(backend, extra, directory, onMetric) {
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
      messages = (messages + b).slice(-360)
    })
    let banner = ''
    child.stdout.on('data', (b) => {
      banner += b
      const lines = banner.split(/\r?\n/)
      banner = lines.pop()
      for (const line of lines) {
        const url = hono
          ? line.match(/MIRA_HONO_LISTENING (http:\/\/127\.0\.0\.1:\d+)$/)
          : line.match(/MIRA_PLATFORM_READY (http:\/\/127\.0\.0\.1:\d+)$/)
        if (url) {
          clearTimeout(timer)
          resolve(url[1])
        }
        if (onMetric && line.startsWith('MIRA_CATALOG_METRICS ')) {
          try {
            onMetric(JSON.parse(line.slice('MIRA_CATALOG_METRICS '.length)))
          } catch {
            onMetric(null)
          }
        }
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
    default:
      throw Error('unexpected adapter')
  }
}
