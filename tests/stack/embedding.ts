import { createServer } from 'node:http'
import { resolve } from 'node:path'
import { getLlama } from 'node-llama-cpp'
import { check } from '../../apps/api/src/domain/core.ts'
import { LocalQueue } from '../../apps/api/src/infrastructure/queue/queue.ts'
import { type Lab, listen, close, secret } from './engine.ts'

export async function embeddings(lab: Lab) {
  const apiKey = secret()
  const llama = await getLlama({ build: 'never' })
  const model = await llama.loadModel({ modelPath: resolve('.data/models/qwen-embedding.gguf') })
  lab.after(() => model.dispose())
  const context = await model.createEmbeddingContext({ contextSize: 2048 })
  lab.after(() => context.dispose())
  const queue = new LocalQueue()
  let vectors = 0
  const names: string[] = []
  const server = createServer(async (req, res) => {
    const done = (code: number, data: object) => {
      res.writeHead(code, { 'Content-Type': 'application/json' })
      res.end(JSON.stringify(data))
    }
    let release: (() => void) | undefined
    try {
      names.push(req.url!.split('?')[0])
      if (req.headers.authorization !== 'Bearer ' + apiKey)
        return done(401, { error: 'authentication required' })
      if (req.url === '/v1/models')
        return done(200, {
          object: 'list',
          data: [{ id: 'qwen3-embedding', object: 'model', owned_by: 'mira' }],
        })
      if (req.method !== 'POST' || req.url !== '/v1/embeddings')
        return done(404, { error: 'unknown endpoint' })
      let raw = ''
      for await (const b of req) {
        raw += b
        check(raw.length <= 120000)
      }
      const { input } = JSON.parse(raw)
      const batch: string[] = Array.isArray(input) ? input : [input]
      check(
        batch.length > 0 &&
          batch.length <= 64 &&
          batch.every((q) => typeof q === 'string' && q.length <= 3700),
      )
      const data = []
      let tokens = 0
      release = await queue.acquire(AbortSignal.timeout(30000), () => {})
      for (const text of batch) {
        const vector = (await context.getEmbeddingFor(text)).vector
        tokens += model.tokenize(text).length
        check(vector.length === 1024)
        data.push({ object: 'embedding', embedding: Array.from(vector), index: data.length })
        vectors++
      }
      done(200, {
        model: 'qwen3-embedding',
        object: 'list',
        data,
        usage: { prompt_tokens: tokens, total_tokens: tokens },
      })
    } catch {
      done(400, { error: 'invalid embedding request' })
    } finally {
      release?.()
    }
  })
  const base = (await listen(server)).replace('127.0.0.1', 'host.docker.internal') + '/v1'
  lab.after(() => close(server))
  return { base, apiKey, count: () => vectors, names }
}
