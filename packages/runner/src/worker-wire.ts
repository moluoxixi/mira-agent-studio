import { createHmac, timingSafeEqual } from 'node:crypto'
import { check, digest, allow, safeUrl } from './guards.ts'
import { proposal, incompatible, type Command, type Frame } from './runtime-protocol.ts'
import { runtimeVersion } from '@mira/domain/execution'
import type { Harness, Environment } from '@mira/contracts/execution'
import type { IsolationRecord } from '@mira/domain/types'

export type WorkerIdentity = { name: string; key: string }
export type Target = WorkerIdentity & { url: string }
export type RunSpec = {
  id: string
  engine: Harness
  steps: number
  sandbox: NonNullable<Environment['sandbox']>
  image?: string
  attempt: number
  epoch: number
  owner: string
  job: string
  run: string
}
export type Receipt = NonNullable<IsolationRecord['remote']>[number]
export type Reply = { seq: number; input: string; type: 'generate' | 'request' | 'done'; output: string }
export function workerIdentity(name: string, key: string): WorkerIdentity {
  check(typeof name === 'string' && /^[a-z][a-z0-9-]{0,31}$/.test(name), '请配置独立的执行节点名称')
  check(typeof key === 'string' && /^[!-~]{32,512}$/.test(key), '请单独配置执行节点的签名密钥')
  return { name, key }
}
export function target(name: string, key: string, url: string): Target {
  const endpoint = new URL(safeUrl(url))
  check(endpoint.pathname === '/', '执行节点地址只能包含源地址')
  return { ...workerIdentity(name, key), url: endpoint.origin }
}
export function validateSpec(spec: RunSpec) {
  const id = (s: string) => typeof s === 'string' && /^[a-zA-Z0-9_-]{12,80}$/.test(s)
  check(
    spec &&
      id(spec.id) &&
      id(spec.owner) &&
      id(spec.job) &&
      id(spec.run) &&
      Object.hasOwn(runtimeVersion, spec.engine) &&
      typeof spec.engine === 'string' &&
      ['default', 'docker', 'opensandbox'].includes(spec.sandbox) &&
      Number.isInteger(spec.steps) &&
      spec.steps >= 1 &&
      spec.steps <= 9 &&
      Number.isSafeInteger(spec.attempt) &&
      spec.attempt > 0 &&
      Number.isSafeInteger(spec.epoch) &&
      spec.epoch > 0 &&
      (spec.image === undefined || /^sha256:[a-f0-9]{64}$/.test(spec.image)),
    incompatible,
  )
}

export function mac(node: WorkerIdentity, label: string, body: string) {
  return createHmac('sha256', node.key)
    .update(JSON.stringify(['mira-runtime/v1', node.name, label, body]))
    .digest('hex')
}
export function signed(
  node: WorkerIdentity,
  method: string,
  path: string,
  scope: string,
  body: string,
  until = Date.now() + 15000,
) {
  const message = JSON.stringify([method, path, scope, until, digest(body)])
  return {
    'x-mira-until': String(until),
    'x-mira-scope': scope,
    'x-mira-signature': mac(node, 'request', message),
  }
}
export function verifySignature(
  node: WorkerIdentity,
  method: string,
  path: string,
  headers: Record<string, string | string[] | undefined>,
  body: string,
) {
  const scope = headers['x-mira-scope'],
    proof = headers['x-mira-signature'],
    until = Number(headers['x-mira-until'])
  const now = Date.now()
  allow(
    Number.isSafeInteger(until) &&
      until >= now &&
      until <= now + 20000 &&
      typeof scope === 'string' &&
      (scope === 'health' || /^[0-9a-f]{64}$/.test(scope)) &&
      typeof proof === 'string' &&
      /^[a-f0-9]{64}$/.test(proof),
  )
  const actual = signed(node, method, path, scope, body, until)['x-mira-signature']
  allow(timingSafeEqual(Buffer.from(actual), Buffer.from(proof)))
  return scope
}

// Only opaque keyed receipts leave the worker after a turn. The controller
// already has the original model result and reconstructs the exact proposal.
export function evidence(node: WorkerIdentity, id: string, seq: number, input: Command, frame: Frame): Reply {
  const key = id + '/' + seq
  let output: string
  const type = frame.type
  check(type === 'generate' || type === 'request' || type === 'done', incompatible, 502)
  if (input.type === 'turn') {
    check(type === 'generate' && frame.digest === digest(input.payload), incompatible, 502)
    output = mac(node, key + '/model', frame.digest)
  } else {
    check(
      type !== 'generate' &&
        frame.n === seq / 2 &&
        typeof frame.text === 'string' &&
        frame.text.trim() === input.text.trim(),
      incompatible,
      502,
    )
    output = mac(node, key + '/' + type, JSON.stringify([input.text, frame.action]))
  }
  return { seq, input: mac(node, key, JSON.stringify(input)), type, output }
}

export function restoreFrame(node: WorkerIdentity, id: string, seq: number, input: Command, proof: Reply) {
  const frame: Frame =
    input.type === 'turn'
      ? { type: 'generate', digest: digest(input.payload) }
      : { type: proof.type, n: seq / 2, text: input.text }
  if (input.type === 'result' && proof.type === 'request') frame.action = proposal(input.text)
  const expected = evidence(node, id, seq, input, frame)
  check(
    seq === proof.seq &&
      expected.input === proof.input &&
      expected.output === proof.output &&
      expected.type === proof.type,
    incompatible,
    502,
  )
  return frame
}
