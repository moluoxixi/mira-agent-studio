import {
  Database,
  Failure,
  asObject,
  digest,
  id,
  list,
  shape,
  string,
  text,
  type Json,
} from '../core/public.ts'
import { plain } from '../content/public.ts'
import { fetchObject } from '../outbound/public.ts'
import type { ModelTarget } from '../model/public.ts'

export type Outcome = { state: string; task: string | null; context: string | null; text: string | null }
export type Method = 'SendMessage' | 'GetTask' | 'CancelTask'
const states = new Map([
  ['TASK_STATE_SUBMITTED', 'working'],
  ['TASK_STATE_WORKING', 'working'],
  ['TASK_STATE_INPUT_REQUIRED', 'waiting'],
  ['TASK_STATE_AUTH_REQUIRED', 'waiting'],
  ['TASK_STATE_CANCELED', 'cancelled'],
  ['TASK_STATE_REJECTED', 'failed'],
  ['TASK_STATE_FAILED', 'failed'],
  ['TASK_STATE_COMPLETED', 'done'],
])

function request(target: ModelTarget, path: string, input?: object) {
  if (target.kind !== 'a2a') throw Failure.forbidden()
  return fetchObject(target.baseUrl + path, target.token, target.timeoutMs, input, 'a2a')
}

export async function inspect(target: ModelTarget) {
  const card = await request(target, '/.well-known/agent-card.json')
  const name = plain(text(card, 'name', 120), 120),
    version = plain(text(card, 'version', 60), 60)
  let found = false
  for (const item of list(card, 'supportedInterfaces', 12).map(asObject)) {
    if (item.protocolBinding !== 'JSONRPC' || item.protocolVersion !== '1.0') continue
    if (found || target.baseUrl + '/rpc' !== item.url) throw new Failure(409, 'A2A_CARD_CHANGED')
    found = true
  }
  if (
    !found ||
    !list(card, 'defaultInputModes', 20).includes('text/plain') ||
    !list(card, 'defaultOutputModes', 20).includes('text/plain')
  )
    throw Failure.malformed()
  return { name, version, digest: digest(card), document: card }
}

export function message(value: unknown) {
  const parts = list(asObject(value), 'parts', 16).map(asObject)
  return plain(
    parts
      .map((part) => {
        shape(part, 'text')
        return text(part, 'text', 10000)
      })
      .join('\n'),
    10000,
  )
}

export function task(value: unknown): Outcome {
  const data = asObject(value)
  const key = id(data, 'id'),
    context = id(data, 'contextId'),
    status = asObject(data.status)
  const state = states.get(string(status, 'state'))
  if (!state) throw Failure.malformed()
  let output: string | null = null
  if (state === 'done') {
    const artifacts = 'artifacts' in data ? list(data, 'artifacts', 16) : []
    output = artifacts.length ? plain(artifacts.map(message).join('\n'), 10000) : message(status.message)
  }
  return { state, task: key, context, text: output }
}

export async function call(
  target: ModelTarget,
  method: Method,
  identity: string,
  content: string | null,
): Promise<Outcome> {
  const sending = method === 'SendMessage'
  const params = sending
    ? { message: { messageId: identity, role: 'ROLE_USER', parts: [{ text: content }] } }
    : { id: identity }
  const query = { id: Database.id(), method, jsonrpc: '2.0', params }
  const result = await request(target, '/rpc', query)
  if (result.jsonrpc !== '2.0' || result.id !== query.id || 'error' in result) throw Failure.malformed()
  const body: Json = asObject(result.result)
  if (!sending) return task(body)
  if ('task' in body === 'message' in body) throw Failure.malformed()
  if ('task' in body) return task(body.task)
  const reply = asObject(body.message)
  id(reply, 'messageId')
  if (reply.role !== 'ROLE_AGENT') throw Failure.malformed()
  return { state: 'done', task: null, context: null, text: message(reply) }
}
