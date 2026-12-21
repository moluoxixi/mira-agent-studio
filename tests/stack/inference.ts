import { createServer } from 'node:http'
import { readFileSync } from 'node:fs'
import { type Lab, listen, close, secret, live } from './engine.ts'
import { generate, providers, unload } from '../../apps/api/src/modules/models/models.ts'
import { check, uid } from '../../apps/api/src/domain/core.ts'
import type { Turn } from '@mira/contracts/sessions'
import { LocalQueue } from '../../apps/api/src/infrastructure/queue/queue.ts'

// A real local Qwen model behind a narrow OpenAI-compatible text endpoint.
// Both native Responses and Chat use the same real model and token meter.
export async function inference(lab: Lab) {
  const key = secret(),
    master = 'sk-' + secret()
  const queue = new LocalQueue()
  const model = providers('').find((m) => m.id === 'local')
  check(model?.ready && model.name === 'Qwen3.5-2B', '网关联调需要准备 Qwen3.5-2B')
  const requests: { path: string; input: string; deltas: number; ok: boolean }[] = []
  const server = createServer(async (req, res) => {
    if (req.headers.authorization !== 'Bearer ' + key) {
      res.writeHead(401)
      res.end()
      return
    }
    if (req.method === 'GET' && req.url === '/v1/models') {
      res.writeHead(200, { 'Content-Type': 'application/json' })
      res.end(
        JSON.stringify({
          object: 'list',
          data: [
            {
              id: 'qwen3.5-2b',
              object: 'model',
              created: Math.floor(Date.now() / 1000),
              owned_by: 'mira-local',
            },
          ],
        }),
      )
      return
    }
    const call = { path: req.url!, input: '', deltas: 0, ok: false }
    requests.push(call)
    const native = req.url === '/v1/responses'
    if (req.method !== 'POST' || (!native && req.url !== '/v1/chat/completions')) {
      res.writeHead(404)
      res.end()
      return
    }
    const abort = new AbortController(),
      signal = AbortSignal.any([abort.signal, AbortSignal.timeout(95000)])
    res.on('close', () => {
      if (!res.writableEnded) abort.abort()
    })
    let release: (() => void) | undefined
    try {
      let raw = ''
      for await (const b of req) {
        raw += b
        check(raw.length < 1024 * 1024)
      }
      const input = JSON.parse(raw)
      check(input.model === 'qwen3.5-2b' && !input.tools?.length && input.stream === true)
      if (native) check(!input.store)
      const parts = native
        ? [...(input.instructions ? [{ role: 'system', content: input.instructions }] : []), ...input.input]
        : input.messages
      const messages: Turn[] = parts.map((m: any) => ({
        role: m.role,
        text: typeof m.content === 'string' ? m.content : m.content.map((v: any) => v.text).join('\n'),
      }))
      call.input = messages.map((m) => m.text).join('\n')
      const system = messages
        .filter((m: any) => ['system', 'developer'].includes(m.role))
        .map((m) => m.text)
        .join('\n')
      const history = messages.filter((m) => m.role === 'user' || m.role === 'assistant')
      const prompt = history.pop()
      check(prompt?.role === 'user' && system.length)
      release = await queue.acquire(signal, () => {})
      res.writeHead(200, { 'Content-Type': 'text/event-stream', 'Cache-Control': 'no-store' })
      if (native) {
        let n = 0
        const send = (type: string, fields: object) =>
          res.write(
            'event: ' +
              type +
              '\ndata: ' +
              JSON.stringify({ type, sequence_number: n++, ...fields }) +
              '\n\n',
          )
        const response = {
          id: 'resp_' + uid(),
          object: 'response',
          created_at: Math.floor(Date.now() / 1000),
          status: 'in_progress',
          model: input.model,
          output: [],
          error: null,
          incomplete_details: null,
          tools: [],
          store: false,
          parallel_tool_calls: false,
          tool_choice: 'none',
          metadata: {},
          usage: null,
          max_output_tokens: 1024,
          text: { format: { type: 'text' } },
          temperature: 0,
          top_p: 1,
          truncation: 'disabled',
          background: false,
        }
        const item = {
          type: 'message',
          id: 'msg_' + uid(),
          status: 'in_progress',
          role: 'assistant',
          content: [],
        }
        const index = { output_index: 0, content_index: 0, item_id: item.id }
        const part = { type: 'output_text', annotations: [], logprobs: [], text: '' }
        send('response.created', { response })
        send('response.in_progress', { response })
        send('response.output_item.added', { output_index: 0, item })
        send('response.content_part.added', { ...index, part })
        let usage = {}
        const final = await generate({
          model,
          text: prompt.text,
          history,
          system,
          signal,
          emit(delta) {
            call.deltas++
            send('response.output_text.delta', { ...index, delta, logprobs: [] })
          },
          usage(a, b) {
            usage = {
              input_tokens: a,
              input_tokens_details: { cached_tokens: 0 },
              output_tokens: b,
              output_tokens_details: { reasoning_tokens: 0 },
              total_tokens: a + b,
            }
          },
        })
        part.text = final.text
        const done = { ...item, status: 'completed', content: [part] }
        send('response.output_text.done', { ...index, text: part.text, logprobs: [] })
        send('response.content_part.done', { ...index, part })
        send('response.output_item.done', { output_index: 0, item: done })
        send('response.completed', {
          response: {
            ...response,
            status: 'completed',
            completed_at: Math.floor(Date.now() / 1000),
            output: [done],
            usage,
          },
        })
        call.ok = true
        res.end('data: [DONE]\n\n')
        return
      }
      const frame = {
        id: 'chatcmpl-' + uid(),
        object: 'chat.completion.chunk',
        model: input.model,
        created: Math.floor(Date.now() / 1000),
      }
      const send = (choices: any[], usage?: object) =>
        res.write('data: ' + JSON.stringify({ ...frame, choices, usage }) + '\n\n')
      send([{ index: 0, delta: { role: 'assistant', content: '' }, finish_reason: null }])
      let usage = {}
      await generate({
        model,
        text: prompt.text,
        history,
        system,
        signal,
        emit(s) {
          call.deltas++
          send([{ index: 0, delta: { content: s }, finish_reason: null }])
        },
        usage(a, b) {
          usage = { prompt_tokens: a, completion_tokens: b, total_tokens: a + b }
        },
      })
      send([{ index: 0, delta: {}, finish_reason: 'stop' }])
      send([], usage)
      call.ok = true
      res.end('data: [DONE]\n\n')
    } catch {
      if (!res.headersSent) res.writeHead(400, { 'Content-Type': 'application/json' })
      res.end(JSON.stringify({ error: { message: 'local inference unavailable' } }))
    } finally {
      release?.()
    }
  })
  const url = await listen(server)
  lab.after(async () => {
    await close(server)
    await unload()
  })
  const config = readFileSync(new URL('../../deploy/stack/litellm.yaml', import.meta.url), 'utf8')
  const llm = await lab.service('litellm', {
    mem: 1400,
    ports: [4000],
    env: {
      LITELLM_LOCAL_MODEL_COST_MAP: 'True',
      LITELLM_MASTER_KEY: master,
      LITELLM_TELEMETRY: 'False',
      LITELLM_LOG: 'ERROR',
      MIRA_INFERENCE_KEY: key,
      MIRA_INFERENCE_URL: url.replace('127.0.0.1', 'host.docker.internal') + '/v1',
    },
    mounts: [[lab.file('litellm.yaml', config, true), '/app/mira.yaml']],
    cmd: ['--config', '/app/mira.yaml', '--port', '4000', '--num_workers', '1'],
  })
  await live(llm.url + '/health/liveliness', 120000)
  return { url: llm.url + '/v1', master, requests }
}
