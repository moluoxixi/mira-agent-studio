import { createHash } from 'node:crypto'

export type Json = Record<string, unknown>
export type Db03Actor = Readonly<{
  tenant: string
  actor: string
  space: string | null
  sessionId: string
  identityEpoch: number
  node: boolean
}>
export type Routes = Record<string, readonly string[]>
export type Handler = (actor: Db03Actor, operation: string, input: Json) => object | Promise<object>
export type Env = Readonly<Record<string, string | undefined>>
export type SqlValue = string | number | Uint8Array | null

export class Failure extends Error {
  readonly status: number
  readonly code: string
  constructor(status: number, code: string) {
    super(code)
    this.status = status
    this.code = code
  }
  static invalid() {
    return new Failure(400, 'INVALID_REQUEST')
  }
  static unauthorized() {
    return new Failure(401, 'UNAUTHENTICATED')
  }
  static forbidden() {
    return new Failure(403, 'FORBIDDEN')
  }
  static invisible() {
    return new Failure(404, 'NOT_VISIBLE')
  }
  static mismatch() {
    return new Failure(409, 'SOURCE_MISMATCH')
  }
  static malformed() {
    return new Failure(502, 'UPSTREAM_INVALID')
  }
  static unavailable() {
    return new Failure(503, 'CAPABILITY_UNAVAILABLE')
  }
  static fromUpstream(status: number) {
    if (status === 429) return new Failure(429, 'RATE_LIMITED')
    if (status === 408 || status === 504) return new Failure(504, 'UPSTREAM_TIMEOUT')
    return Failure.unavailable()
  }
}

export function asObject(value: unknown): Json {
  if (!value || typeof value !== 'object' || Array.isArray(value)) throw Failure.invalid()
  return value as Json
}

export function parseObject(bytes: Uint8Array | string): Json {
  try {
    const content =
      typeof bytes === 'string'
        ? bytes.replace(/^\uFEFF/, '')
        : new TextDecoder('utf-8', { fatal: true }).decode(bytes)
    // Keep JSON syntax and unescaping in the native parser. Retain duplicate names before it collapses them.
    const stack: (Set<string> | null)[] = []
    for (let i = 0; i < content.length; i++) {
      const c = content[i]
      if (c === '{' || c === '[') {
        if (stack.length >= 64) throw Failure.invalid()
        stack.push(c === '{' ? new Set() : null)
      } else if (c === '}' || c === ']') stack.pop()
      else if (c === '"') {
        const start = i
        while (++i < content.length && content[i] !== '"') if (content[i] === '\\') i++
        const names = stack.at(-1)
        let next = i + 1
        while (next < content.length && /[ \t\r\n]/.test(content[next])) next++
        const key = !!names && content[next] === ':'
        if (key || i - start - 1 > 1048576) {
          const name = JSON.parse(content.slice(start, i + 1)) as string
          if (name.length > 1048576 || (key && names.has(name))) throw Failure.invalid()
          if (key) names.add(name)
        }
      } else if (c === '-' || (c >= '0' && c <= '9')) {
        const start = i
        while (i + 1 < content.length && /[0-9Ee+.\-]/.test(content[i + 1])) i++
        if (i - start >= 100 || !Number.isFinite(Number(content.slice(start, i + 1)))) throw Failure.invalid()
      }
    }
    return asObject(JSON.parse(content))
  } catch {
    throw Failure.invalid()
  }
}

export function shape(input: Json, ...names: string[]) {
  if (
    Object.keys(asObject(input)).length !== names.length ||
    names.some((name) => !Object.hasOwn(input, name) || input[name] == null)
  )
    throw Failure.invalid()
}
export function only(input: Json, ...names: string[]) {
  if (Object.keys(asObject(input)).some((key) => !names.includes(key))) throw Failure.invalid()
}
export function write(input: Json, ...names: string[]) {
  only(input, 'requestId', 'expectedRevision', ...names)
  id(input, 'requestId')
  expected(input)
}
export function string(input: Json, key: string): string {
  const value = input[key]
  if (typeof value !== 'string' || /[\0\uD800-\uDFFF]/u.test(value)) throw Failure.invalid()
  return value
}
export function text(input: Json, key: string, max: number) {
  const value = string(input, key)
  if (!value.trim() || value.length > max) throw Failure.invalid()
  return value
}
export function id(input: Json, key: string) {
  const value = string(input, key)
  if (!/^[a-zA-Z0-9_-]{1,96}$/.test(value)) throw Failure.invalid()
  return value
}
export function envName(input: Json, key: string) {
  const value = string(input, key)
  if (!/^[A-Z_][A-Z0-9_]{0,95}$/.test(value)) throw Failure.invalid()
  return value
}
export function bool(input: Json, key: string) {
  const value = input[key]
  if (typeof value !== 'boolean') throw Failure.invalid()
  return value
}
export function amount(input: Json, key: string) {
  const value = input[key]
  if (typeof value !== 'number' || !Number.isSafeInteger(value) || value < 0) throw Failure.invalid()
  return value
}
export function positive(input: Json, key: string) {
  const value = amount(input, key)
  if (!value) throw Failure.invalid()
  return value
}
export function choice<T extends string>(input: Json, key: string, ...values: T[]): T {
  const value = string(input, key)
  if (!values.includes(value as T)) throw Failure.invalid()
  return value as T
}
export function list(input: Json, key: string, max: number): unknown[] {
  const value = input[key]
  if (!Array.isArray(value) || value.length > max) throw Failure.invalid()
  return value
}
export function ids(input: Json, key: string, max: number) {
  const values = list(input, key, max).map((value) => id({ value }, 'value'))
  if (new Set(values).size !== values.length) throw Failure.invalid()
  return values
}
export function expected(input: Json) {
  return amount(input, 'expectedRevision')
}
export function conflict() {
  return new Failure(409, 'REVISION_CONFLICT')
}
export function revision(input: Json, actual: number) {
  if (actual !== expected(input)) throw conflict()
  return actual + 1
}
export function changed(affected: number) {
  if (affected !== 1) throw conflict()
}
export function requiredColumn<T>(value: T | null): T {
  if (value == null) throw Failure.unavailable()
  return value
}

export function found<T>(value: T | null | undefined): T {
  if (value == null) throw Failure.invisible()
  return value
}
export function space(actor: Db03Actor) {
  if (!actor.space) throw Failure.forbidden()
  return actor.space
}
export function sha256(bytes: Uint8Array | string) {
  return createHash('sha256').update(bytes).digest('hex')
}
export function hash(...values: string[]) {
  return sha256(values.join('\n'))
}

export function canonical(value: unknown): string {
  if (Array.isArray(value)) return '[' + value.map((item) => canonical(item ?? null)).join(',') + ']'
  if (value && typeof value === 'object') {
    const data = asObject(value)
    return (
      '{' +
      Object.keys(data)
        .sort()
        .filter((key) => data[key] !== undefined)
        .map((key) => JSON.stringify(key) + ':' + canonical(data[key]))
        .join(',') +
      '}'
    )
  }
  return JSON.stringify(value)
}

export function digest(input: unknown) {
  return sha256(canonical(input))
}
