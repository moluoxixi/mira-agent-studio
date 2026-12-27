import { generateText, streamText } from 'ai'
import type {
  LanguageModelV4,
  LanguageModelV4CallOptions,
  LanguageModelV4StreamPart,
  LanguageModelV4Usage,
} from '@ai-sdk/provider'
import { Failure, amount, asObject, parseObject, type Json } from '../core/public.ts'
import type { ModelTarget } from './connections.ts'

type Completion = { answer: string; tokens: number; complete: boolean }
type Publish = (snapshot: string) => Promise<void>
const maxBytes = 1_048_576
const finish = { unified: 'stop' as const, raw: 'stop' }

function metered(value: unknown): LanguageModelV4Usage {
  const input = asObject(value)
  const prompt = amount(input, 'prompt_tokens'),
    output = amount(input, 'completion_tokens')
  if (amount(input, 'total_tokens') !== prompt + output) throw Failure.malformed()
  return {
    inputTokens: { total: prompt, noCache: prompt, cacheRead: undefined, cacheWrite: undefined },
    outputTokens: { total: output, text: output, reasoning: undefined },
  }
}

async function* chunks(response: Response) {
  if (!response.body) throw Failure.malformed()
  const reader = response.body.getReader()
  const decode = new TextDecoder('utf-8', { fatal: true })
  let bytes = 0
  try {
    for (;;) {
      const part = await reader.read()
      if (part.done) break
      bytes += part.value.byteLength
      if (bytes > maxBytes) throw Failure.malformed()
      yield decode.decode(part.value, { stream: true })
    }
    yield decode.decode()
  } finally {
    await reader.cancel().catch(() => {})
  }
}

async function* events(response: Response) {
  let buffer = ''
  for await (const text of chunks(response)) {
    buffer += text
    let split: number
    while ((split = buffer.indexOf('\n')) >= 0) {
      const line = buffer.slice(0, split).trim()
      buffer = buffer.slice(split + 1)
      if (!line || line.startsWith(':')) continue
      if (!line.startsWith('data:')) throw Failure.malformed()
      const value = line.slice(5).trim()
      if (value === '[DONE]') return
      yield parseObject(value)
    }
  }
  throw Failure.malformed()
}

function unsafe(message: Json) {
  return (
    message.refusal != null ||
    message.function_call != null ||
    (message.tool_calls != null && (!Array.isArray(message.tool_calls) || message.tool_calls.length !== 0))
  )
}

function single(raw: Json, model: string) {
  if (raw.model !== model || !Array.isArray(raw.choices) || raw.choices.length !== 1)
    throw Failure.malformed()
  return asObject(raw.choices[0])
}

function optionsText(opts: LanguageModelV4CallOptions) {
  const message = opts.prompt[0]
  if (
    opts.tools?.length ||
    opts.prompt.length !== 1 ||
    message?.role !== 'user' ||
    message.content.length !== 1 ||
    message.content[0].type !== 'text'
  )
    throw Failure.invalid()
  return message.content[0].text
}

// Only the text capability is exposed to Core. A provider never chooses the
// destination, the model version, the idempotency key, or an executable tool.
function adapter(target: ModelTarget, origin: string, modelId: string, maxOutput: number): LanguageModelV4 {
  async function call(opts: LanguageModelV4CallOptions, stream: boolean) {
    const body = {
      model: modelId,
      messages: [{ role: 'user', content: optionsText(opts) }],
      max_tokens: maxOutput,
      n: 1,
      stream,
      ...(stream ? { stream_options: { include_usage: true } } : {}),
    }
    const response = await fetch(target.baseUrl + '/v1/chat/completions', {
      method: 'POST',
      redirect: 'error',
      body: JSON.stringify(body),
      signal: opts.abortSignal,
      headers: {
        'Content-Type': 'application/json',
        'X-Mira-Origin': origin,
        Authorization: 'Bearer ' + target.token,
      },
    })
    if (!response.ok) {
      await response.body?.cancel()
      throw Failure.fromUpstream(response.status)
    }
    return response
  }
  return {
    specificationVersion: 'v4',
    provider: 'mira.pinned',
    modelId,
    supportedUrls: {},
    async doGenerate(opts) {
      const res = await call(opts, false)
      let text = ''
      for await (const part of chunks(res)) text += part
      const raw = parseObject(text)
      if (raw.model !== modelId) throw Failure.malformed()
      const usage = metered(raw.usage)
      let safe = ''
      if (Array.isArray(raw.choices) && raw.choices.length === 1) {
        const choice = single(raw, modelId)
        if (choice.message && typeof choice.message === 'object') {
          const message = asObject(choice.message)
          if (
            choice.finish_reason === 'stop' &&
            message.role === 'assistant' &&
            !unsafe(message) &&
            typeof message.content === 'string' &&
            message.content.length <= 131072 &&
            !message.content.includes(target.token)
          )
            safe = message.content
        }
      }
      return { content: [{ type: 'text', text: safe }], finishReason: finish, usage, warnings: [] }
    },
    async doStream(opts) {
      const response = await call(opts, true)
      const stream = new ReadableStream<LanguageModelV4StreamPart>({
        async start(controller) {
          controller.enqueue({ type: 'stream-start', warnings: [] })
          controller.enqueue({ type: 'text-start', id: 'answer' })
          let stopped = false,
            usage: LanguageModelV4Usage | undefined,
            frames = 0,
            text = ''
          for await (const raw of events(response)) {
            if (usage || raw.model !== modelId || ++frames > 65536) throw Failure.malformed()
            if (raw.usage != null) usage = metered(raw.usage)
            if (stopped && usage && Array.isArray(raw.choices) && !raw.choices.length) continue
            if (stopped) throw Failure.malformed()
            const choice = single(raw, modelId),
              delta = asObject(choice.delta)
            if (choice.index !== 0 || (delta.role != null && delta.role !== 'assistant') || unsafe(delta))
              throw Failure.malformed()
            if (choice.finish_reason != null) {
              if (choice.finish_reason !== 'stop') throw Failure.malformed()
              stopped = true
            }
            if (delta.content == null || delta.content === '') continue
            if (typeof delta.content !== 'string' || text.length + delta.content.length > 131072)
              throw Failure.malformed()
            const offset = Math.max(0, text.length - target.token.length)
            text += delta.content
            if (text.indexOf(target.token, offset) !== -1) throw Failure.malformed()
            controller.enqueue({ type: 'text-delta', id: 'answer', delta: delta.content })
          }
          if (!usage || !stopped) throw Failure.malformed()
          controller.enqueue({ type: 'text-end', id: 'answer' })
          controller.enqueue({ type: 'finish', usage, finishReason: finish })
          controller.close()
        },
      })
      return { stream }
    },
  }
}

function safePrefix(answer: string, token: string) {
  let start = answer.indexOf(token[0], Math.max(0, answer.length - token.length + 1))
  while (start >= 0 && !token.startsWith(answer.slice(start))) start = answer.indexOf(token[0], start + 1)
  return start < 0 ? answer : answer.slice(0, start)
}

export async function completion(
  target: ModelTarget,
  origin: string,
  modelId: string,
  prompt: string,
  maxOutput: number,
  publish?: Publish,
): Promise<Completion> {
  const cancel = new AbortController()
  const opts = {
    model: adapter(target, origin, modelId, maxOutput),
    prompt,
    maxRetries: 0,
    maxOutputTokens: maxOutput,
    abortSignal: AbortSignal.any([cancel.signal, AbortSignal.timeout(target.timeoutMs)]),
  }
  try {
    let answer = '',
      usage
    if (publish) {
      const result = streamText({ ...opts, onError: () => {} })
      let next = 0
      for await (const delta of result.textStream) {
        answer += delta
        if (Date.now() >= next && !/[\uD800-\uDBFF]$/.test(answer)) {
          const value = safePrefix(answer, target.token)
          if (value) await publish(value)
          next = Date.now() + 150
        }
      }
      if ((await result.finishReason) !== 'stop') throw Failure.malformed()
      usage = await result.usage
    } else {
      const result = await generateText(opts)
      answer = result.text
      usage = result.usage
    }
    if (usage.totalTokens == null || usage.outputTokens == null) throw Failure.malformed()
    const complete = !!answer.trim() && usage.outputTokens <= maxOutput
    return { answer: complete ? answer : '', tokens: usage.totalTokens, complete }
  } catch {
    throw Failure.unavailable()
  } finally {
    cancel.abort()
  }
}
