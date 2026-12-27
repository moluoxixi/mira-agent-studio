import { smallJson } from '../../infrastructure/upstream.ts'
import { existsSync } from 'node:fs'
import { resolve } from 'node:path'
import type { LlamaModel } from 'node-llama-cpp'
import type { Model } from '@mira/contracts/models'
import { check, AppError, fingerprint } from '@mira/runner/guards'

const modelFile = resolve(process.env.MIRA_MODEL_FILE || '.data/models/qwen-local.gguf')
const largerModelFile = resolve('.data/models/qwen-local-4b.gguf')
const remoteBase = process.env.RESPONSES_BASE_URL
const remoteModel = process.env.RESPONSES_MODEL
const remoteId = 'responses-' + fingerprint([remoteModel, remoteBase]).slice(0, 16)
const allowedTeams = (process.env.RESPONSES_TEAMS || '').split(',').map((s) => s.trim())
export function providers(team: string): Model[] {
  const available: Model[] = [
    {
      id: 'local',
      name: 'Qwen3.5-2B',
      provider: 'local',
      free: true,
      ready: existsSync(modelFile),
      context: 8192,
    },
  ]
  // An installed weight is only a choice. Each team must still opt in.
  if (existsSync(largerModelFile))
    available.push({
      id: 'local-4b',
      name: 'Qwen3.5-4B',
      provider: 'local',
      free: true,
      ready: true,
      context: 8192,
    })
  if (remoteModel && remoteBase && allowedTeams.includes(team)) {
    const url = new URL(remoteBase)
    check(
      url.protocol === 'https:' ||
        (url.protocol === 'http:' && ['127.0.0.1', 'localhost'].includes(url.hostname)),
      '模型地址需要 HTTPS 或本机服务',
    )
    check(!url.username && !url.password && !url.search && !url.hash, '模型地址不能携带凭据')
    available.push({ id: remoteId, name: remoteModel, provider: 'responses', ready: true, context: 16384 })
  }
  return available
}
import type { Generate } from '@mira/runner/ports'
export type { Generate } from '@mira/runner/ports'
type Generation = Parameters<Generate>[0]
let loading: Promise<LlamaModel> | undefined
let loadedPath: string | undefined
let idle: ReturnType<typeof setTimeout> | undefined
let localBusy = false
// Help the compact tokenizer keep Chinese relative times separate from adjacent
// two-character forms of address. Leave quoted and structured inputs unchanged.
export function localText(system: string, message: string) {
  if (!system.includes('时间') || /["`「『“{}\[\]<>]/u.test(message)) return message
  const separated = message.replace(
    /(^|[，。；！：、\s])([小老][\p{Script=Han}])((?:今|明|后)(?:天|早|晚|上午|下午|中午|傍晚)|(?:本|这|下)?(?:周|星期)[一二三四五六日天](?:上午|下午|中午|晚上|早上|傍晚)?)/gu,
    '$1$2 $3 ',
  )
  // A shift boundary is an explicit time even if the person is unknown.
  return separated.replace(
    /(^|[，。；！：、\s])((?:今天|明天|后天|(?:本|这|下)?周[一二三四五六日天])?(?:开店|闭店|交班|下班|开门|打烊)(?:之前|之后|前|后|时))(?=[\p{Script=Han}])/gu,
    '$1$2 ',
  )
}
async function loadLocal(modelPath: string) {
  const { getLlama } = await import('node-llama-cpp')
  const llama = await getLlama({ build: 'never' })
  return llama.loadModel({ modelPath })
}
export async function unload() {
  clearTimeout(idle)
  if (loading) {
    const old = loading
    loading = undefined
    loadedPath = undefined
    await (await old).dispose()
  }
}
async function local({ model: selected, system, history, text, signal, emit, usage }: Generation) {
  // The built-in handover example used to demonstrate only two missing
  // fields. Show a missing owner independently when an explicit shift is given.
  if (
    system.includes('每件事独立一行') &&
    system.includes('| 负责人 | 时间 | 任务 |') &&
    /(?:开店|闭店|交班|下班|开门|打烊)(?:之前|之后|前|后|时)/u.test(text)
  )
    system +=
      '\n示例输入：小黄 本周三 核对价格，明天开店前整理货架。\n| 负责人 | 时间 | 任务 |\n| --- | --- | --- |\n| 小黄 | 本周三 | 核对价格 |\n| 待确认 | 明天开店前 | 整理货架 |'
  check(!localBusy, '本地模型正在回答其他问题，请稍后再试', 429)
  localBusy = true
  clearTimeout(idle)
  try {
    const { LlamaChatSession, QwenChatWrapper } = await import('node-llama-cpp')
    check(selected.id === 'local' || selected.id === 'local-4b', '未知的本机模型，请检查模型配置')
    const path = selected.id === 'local-4b' ? largerModelFile : modelFile
    // Share the local queue, but never reuse a different set of weights or a chat context.
    if (loading && loadedPath !== path) await unload()
    signal.throwIfAborted()
    loadedPath = path
    const model = await (loading ??= loadLocal(path).catch((e) => {
      loading = undefined
      loadedPath = undefined
      throw e
    }))
    signal.throwIfAborted()
    check(model.tokenize(system + text).length < 6550, '提示词、技能和本次输入超出模型容量，请精简后再试')
    const context = await model.createContext({ contextSize: 8192 })
    try {
      const seq = context.getSequence()
      const chat = new LlamaChatSession({
        contextSequence: seq,
        systemPrompt: system,
        chatWrapper: new QwenChatWrapper({ variation: '3.5', thoughts: 'discourage' }),
      })
      try {
        if (history.length)
          chat.setChatHistory([
            { type: 'system', text: system },
            ...history.map((t) =>
              t.role === 'user'
                ? { type: 'user' as const, text: localText(system, t.text) }
                : { type: 'model' as const, response: [t.text] },
            ),
          ])
        const answer = await chat.prompt(localText(system, text), {
          temperature: 0,
          seed: 42,
          signal,
          maxTokens: 1024,
          budgets: { thoughtTokens: 0 },
          onTextChunk: emit,
        })
        signal.throwIfAborted()
        check(answer.trim(), '模型没有返回内容，请换一种问法')
        usage?.(seq.tokenMeter.usedInputTokens, seq.tokenMeter.usedOutputTokens)
        return { text: answer, tokens: seq.tokenMeter.usedInputTokens + seq.tokenMeter.usedOutputTokens }
      } finally {
        chat.dispose()
      }
    } finally {
      await context.dispose()
    }
  } finally {
    localBusy = false
    idle = setTimeout(() => void unload().catch(() => {}), 180000)
    idle.unref()
  }
}

async function remote({ model, system, history, text, signal, emit, endpoint, usage, delivery }: Generation) {
  const chat = model.provider === 'chat'
  const base = endpoint?.url || remoteBase
  const name = endpoint?.model || remoteModel
  check(
    base &&
      name &&
      (endpoint
        ? endpoint.id === model.id && endpoint.kind === model.provider && endpoint.enabled
        : model.id === remoteId),
    '暂时无法使用此远程模型',
  )
  const token = endpoint ? endpoint.key : process.env.RESPONSES_API_KEY
  const input = [...history.map((t) => ({ role: t.role, content: t.text })), { role: 'user', content: text }]
  const body = chat
    ? {
        model: name,
        messages: [{ role: 'system', content: system }, ...input],
        stream: true,
        stream_options: { include_usage: true },
        max_tokens: 1024,
      }
    : {
        model: name,
        store: false,
        stream: true,
        instructions: system,
        input,
        max_output_tokens: 1024,
      }
  signal.throwIfAborted()
  delivery?.dispatch()
  const response = await fetch(base.replace(/\/$/, '') + (chat ? '/chat/completions' : '/responses'), {
    method: 'POST',
    headers: { 'Content-Type': 'application/json', ...(token ? { Authorization: 'Bearer ' + token } : {}) },
    redirect: 'error',
    signal,
    body: JSON.stringify(body),
  })
  check(response.ok && response.body, '远程模型服务请求失败（HTTP ' + response.status + '）', 502)
  let answer = '',
    tokens = 0,
    done = false
  function bill(u: any) {
    if (!u) return
    const a = u.input_tokens ?? u.prompt_tokens,
      b = u.output_tokens ?? u.completion_tokens
    if (Number.isSafeInteger(a) && a >= 0 && Number.isSafeInteger(b) && b >= 0) {
      usage?.(a, b)
      tokens = a + b
    }
    if (Number.isSafeInteger(u.total_tokens) && u.total_tokens >= 0) tokens = u.total_tokens
  }
  function append(s: any) {
    check(typeof s === 'string' && answer.length + s.length <= 100000, '远程模型返回无效或过长的内容')
    if (s && !answer) delivery?.confirmed()
    answer += s
    if (s) emit(s)
  }
  function chunk(event: any) {
    check(!event.error, '远程模型请求失败', 502)
    bill(event.usage)
    const part = event.choices?.[0]
    if (!part) return
    const value = part.delta?.content ?? part.message?.content
    if (value) append(value)
    if (part.finish_reason) check(part.finish_reason === 'stop', '模型响应未完成，请调整输入后重试')
    if (part.finish_reason === 'stop' || part.message) done = true
  }
  function finish(out: any) {
    check(!out.error && (!out.status || out.status === 'completed'), '模型响应未完成，请调整输入后重试')
    if (!answer) {
      answer =
        out.output_text ||
        out.output
          ?.flatMap((item: any) => item.content || [])
          .filter((c: any) => c.type === 'output_text')
          .map((c: any) => c.text)
          .join('') ||
        ''
      if (answer) {
        delivery?.confirmed()
        emit(answer)
      }
    }
    bill(out.usage)
    done = true
  }
  if (response.headers.get('content-type')?.includes('application/json')) {
    const payload = await smallJson(response)
    if (chat) chunk(payload)
    else finish(payload)
  } else {
    let buffer = ''
    const decoder = new TextDecoder()
    let bytes = 0
    stream: for await (const part of response.body as any) {
      bytes += part.length
      check(bytes < 4000000, '远程模型响应过长')
      buffer += decoder.decode(part, { stream: true })
      check(buffer.length < 2_000_000, '远程模型响应超长')
      const lines = buffer.split(/\r?\n/)
      buffer = lines.pop()!
      for (const line of lines) {
        if (!line.startsWith('data:')) continue
        const s = line.slice(5).trim()
        if (!s) continue
        if (s === '[DONE]') break stream
        const event = JSON.parse(s)
        if (chat) chunk(event)
        else if (event.type === 'response.output_text.delta') {
          append(event.delta)
        } else if (event.type === 'response.completed') finish(event.response)
        else if (['error', 'response.failed', 'response.incomplete'].includes(event.type))
          throw new AppError('远程模型未能完成请求，请重试', 502)
      }
      if (done && !chat) break
    }
  }
  check(done && answer.trim(), '远程模型未返回完整内容', 502)
  return { text: answer, tokens }
}
export const generate: Generate = async (g) => (g.model.provider === 'local' ? local(g) : remote(g))
