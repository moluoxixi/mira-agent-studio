import type { Environment } from '@mira/contracts/execution'
import { runtimeVersion } from '@mira/domain/execution'
import type { IsolationRecord } from '@mira/domain/types'
import { check } from './guards.ts'

export const protocolVersion = 1
export const maxRounds = 9
export const maxFrame = 1_048_576
export const capabilities = ['model', 'proposal', 'usage'] as const
export const incompatible = '执行程序的消息或版本校验未通过'
export type Command =
  | { type: 'turn'; n: number; payload: string; plan: boolean; protocol: number }
  | { type: 'result'; text: string; tokens: number }
export type Frame = Record<string, unknown>
export type RuntimeChannel = {
  stopped: AbortSignal
  receive: (expected: string[], timeout: number, command?: Command) => Promise<Frame>
}
export type OpenChannel = {
  pipe: RuntimeChannel
  ready: Frame
  close: () => Promise<boolean>
}

// Only the two pinned pre-negotiation images may omit the version advertisement.
// Their turn messages were identical. New runtimes must negotiate explicitly.
export function negotiate(ready: Frame, profile: Environment, audit: IsolationRecord) {
  const version = runtimeVersion[profile.engine]
  const legacy =
    ready.protocols === undefined &&
    ready.capabilities === undefined &&
    ((profile.engine === 'dsh' && version === '0.2.3a3') ||
      (profile.engine === 'codex' && version === '0.177.3'))
  check(
    ready.type === 'ready' &&
      typeof version === 'string' &&
      ready.engine === profile.engine &&
      ready.version === version &&
      ready.maxRounds === maxRounds &&
      (legacy ||
        (Array.isArray(ready.protocols) &&
          ready.protocols.includes(protocolVersion) &&
          Array.isArray(ready.capabilities) &&
          capabilities.every((c) => (ready.capabilities as unknown[]).includes(c)))),
    incompatible,
    503,
  )
  check(
    ready.uid === 65532 &&
      ready.network === 'none' &&
      ready.cpu === 1 &&
      ready.pids === 64 &&
      ready.memory === 536870912,
    '独立工作区资源或隔离检查未通过',
    503,
  )
  audit.engineVersion = version
  audit.protocol = legacy ? 0 : protocolVersion
}

export function validateCommand(value: unknown, seq: number, steps: number): asserts value is Command {
  check(
    value &&
      typeof value === 'object' &&
      seq > 0 &&
      Number.isInteger(seq) &&
      seq <= 2 * Math.min(steps, maxRounds),
    incompatible,
  )
  const f = value as Frame
  check(Buffer.byteLength(JSON.stringify(f)) < maxFrame, incompatible)
  if (seq % 2) {
    check(
      f.type === 'turn' &&
        f.n === (seq + 1) / 2 &&
        f.protocol === protocolVersion &&
        typeof f.plan === 'boolean' &&
        typeof f.payload === 'string' &&
        Object.keys(f).length === 5,
      incompatible,
    )
    let input: Frame
    try {
      input = JSON.parse(f.payload)
    } catch {
      check(false, incompatible)
    }
    check(
      input &&
        typeof input.system === 'string' &&
        typeof input.text === 'string' &&
        Array.isArray(input.history) &&
        Object.keys(input).length === 3,
      incompatible,
    )
  } else {
    check(
      f.type === 'result' &&
        typeof f.text === 'string' &&
        f.text.length > 0 &&
        f.text.length <= 150000 &&
        Number.isSafeInteger(f.tokens) &&
        Number(f.tokens) >= 0 &&
        Object.keys(f).length === 3,
      incompatible,
    )
  }
}
export function proposal(text: string) {
  try {
    return JSON.parse(
      text
        .trim()
        .replace(/^\x60{3}(?:json)?\s*/i, '')
        .replace(/\s*\x60{3}$/, ''),
    )
  } catch {
    check(false, incompatible, 502)
  }
}
