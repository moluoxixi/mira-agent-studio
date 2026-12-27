import assert from 'node:assert/strict'
import test from 'node:test'
import { inspect, call, task } from './protocol.ts'
import type { ModelTarget } from '../model/public.ts'
import { Failure } from '../core/public.ts'

const target: ModelTarget = {
  kind: 'a2a',
  baseUrl: 'http://127.0.0.1:4321',
  token: 'synthetic-test-token',
  timeoutMs: 1000,
  unitE8: 1,
}
const rpc = { url: target.baseUrl + '/rpc', protocolBinding: 'JSONRPC', protocolVersion: '1.0' }
const card = {
  name: '校验',
  version: '1.0.1',
  defaultInputModes: ['text/plain'],
  defaultOutputModes: ['text/plain'],
  supportedInterfaces: [rpc],
}
const response = (data: object) =>
  new Response(JSON.stringify(data), { headers: { 'Content-Type': 'application/json' } })
test('T29 · 只接受登记端点的单个 JSON-RPC 接口，响应不能改变请求身份', async (t) => {
  let document = card
  t.mock.method(globalThis, 'fetch', async (url: string, options: RequestInit) => {
    const headers = new Headers(options.headers)
    assert.equal(options.redirect, 'error')
    assert.equal(headers.get('A2A-Version'), '1.0')
    if (url === target.baseUrl + '/.well-known/agent-card.json') return response(document)
    assert.equal(url, target.baseUrl + '/rpc')
    const request = JSON.parse(String(options.body))
    assert.deepEqual(request.params, {
      message: { messageId: 'm1', role: 'ROLE_USER', parts: [{ text: '复核' }] },
    })
    return response({
      id: 'wrong',
      jsonrpc: '2.0',
      result: { message: { role: 'ROLE_AGENT', messageId: 'm2', parts: [{ text: '伪造' }] } },
    })
  })
  assert.equal((await inspect(target)).name, card.name)
  document = { ...card, supportedInterfaces: [rpc, rpc] }
  await assert.rejects(inspect(target), { code: 'A2A_CARD_CHANGED' })
  document = { ...card, supportedInterfaces: [{ ...rpc, url: target.baseUrl + '/moved' }] }
  await assert.rejects(inspect(target), { code: 'A2A_CARD_CHANGED' })
  await assert.rejects(call(target, 'SendMessage', 'm1', '复核'), Failure)
  await assert.rejects(inspect({ ...target, kind: 'model' }), { code: 'FORBIDDEN' })
})

test('T29 · 任务状态仅按明确枚举映射，结果拒绝二进制与未授权字段', () => {
  const source = { id: 't', contextId: 'c', status: { state: 'TASK_STATE_COMPLETED' } }
  const artifact = (part: object) => ({ ...source, artifacts: [{ parts: [part] }] })
  assert.deepEqual(task(artifact({ text: '已完成' })), {
    state: 'done',
    task: 't',
    context: 'c',
    text: '已完成',
  })
  assert.throws(() => task(artifact({ text: '已完成', data: '隐藏' })), Failure)
  assert.throws(() => task({ ...source, status: { state: 'future' } }), Failure)
  assert.throws(() => task({ ...source, contextId: undefined }), Failure)
})
