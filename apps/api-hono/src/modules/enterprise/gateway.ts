import { timingSafeEqual } from 'node:crypto'
import { closeSync, constants, fstatSync, openSync, readFileSync } from 'node:fs'
import {
  Failure,
  asObject,
  conflict,
  id,
  parseObject,
  sha256,
  shape,
  space,
  string,
  type Db03Actor,
  type Env,
  type Json,
} from '../core/public.ts'

const limit = 1_048_576
export function wireDigest(wire: string) {
  return Buffer.from(sha256(wire), 'hex').toString('base64url')
}

function origin(raw: string) {
  if (!/^(?:https:\/\/(?:[a-zA-Z0-9.-]+|\[[a-fA-F0-9:]+\])|http:\/\/127\.0\.0\.1)(?::\d{1,5})?$/.test(raw))
    throw Failure.invalid()
  let endpoint: URL
  try {
    endpoint = new URL(raw)
  } catch {
    throw Failure.invalid()
  }
  if (!endpoint.hostname || endpoint.port === '0') throw Failure.invalid()
  return endpoint.origin
}

function configFile(file: string) {
  try {
    const fd = openSync(file, constants.O_RDONLY | constants.O_NOFOLLOW | constants.O_NONBLOCK)
    try {
      const stats = fstatSync(fd)
      if (!stats.isFile() || stats.size > limit || (stats.mode & 0o077) !== 0) throw Failure.unavailable()
      return parseObject(readFileSync(fd))
    } finally {
      closeSync(fd)
    }
  } catch {
    throw Failure.unavailable()
  }
}

async function checkedReply(response: Response) {
  if (response.status !== 200) {
    await response.body?.cancel()
    switch (response.status) {
      case 400:
        throw Failure.invalid()
      case 403:
        throw Failure.forbidden()
      case 404:
        throw Failure.invisible()
      case 409:
        throw conflict()
      default:
        throw Failure.fromUpstream(response.status)
    }
  }
  if (!response.body) throw Failure.malformed()
  const reader = response.body.getReader()
  try {
    const parts: Uint8Array[] = []
    let bytes = 0
    for (;;) {
      const part = await reader.read()
      if (part.done) break
      bytes += part.value.byteLength
      if (bytes > limit) throw Failure.malformed()
      parts.push(part.value)
    }
    return parseObject(Buffer.concat(parts))
  } catch {
    throw Failure.malformed()
  } finally {
    await reader.cancel().catch(() => {})
  }
}

// Installation credentials are read once from a private file. The public
// catalog and status methods never return installation keys or authority data.
export class Gateway {
  readonly tenant: string
  readonly client: string
  readonly origin: string
  readonly #outbound: string
  readonly #inbound: Buffer

  static load(config: { tenants: readonly Json[]; environment: Env }): Map<string, Gateway> {
    const gateways = new Map<string, Gateway>()
    const file = config.environment.MIRA_DB03_GATEWAY_CONFIG
    if (file == null) return gateways
    const root = configFile(file)
    if ('installations' in root) shape(root, 'installations')
    const entries = 'installations' in root ? root.installations : [root]
    const tenants = new Set(config.tenants.map((value) => id(value, 'tenant')))
    if (!Array.isArray(entries) || !entries.length || entries.length > tenants.size) throw Failure.invalid()
    const origins = new Set<string>(),
      keys = new Set<string>()
    for (const value of entries) {
      const input = asObject(value)
      const instance = new Gateway(input)
      if (!tenants.delete(instance.tenant) || origins.has(instance.origin)) throw Failure.invalid()
      for (const credential of ['gatewayKey', 'callbackKey']) {
        const key = id(input, credential)
        if (key.length !== 43 || keys.has(key)) throw Failure.invalid()
        keys.add(key)
      }
      origins.add(instance.origin)
      gateways.set(instance.tenant, instance)
    }
    return gateways
  }

  private constructor(config: Json) {
    shape(config, 'tenant', 'clientId', 'gateway', 'gatewayKey', 'callbackKey')
    this.tenant = id(config, 'tenant')
    this.client = id(config, 'clientId')
    this.origin = origin(string(config, 'gateway'))
    const basic = (field: string) =>
      'Basic ' + Buffer.from(this.client + ':' + id(config, field)).toString('base64')
    this.#outbound = basic('gatewayKey')
    this.#inbound = Buffer.from(basic('callbackKey'))
  }
  accepts(headers: Headers) {
    const value = Buffer.from(headers.get('authorization') ?? '')
    return (
      !headers.has('origin') &&
      value.byteLength === this.#inbound.byteLength &&
      timingSafeEqual(value, this.#inbound)
    )
  }
  context(a: Db03Actor): Json {
    if (this.tenant !== a.tenant) throw Failure.forbidden()
    return {
      tenant: this.tenant,
      space: space(a),
      actor: a.actor,
      session: wireDigest(JSON.stringify(a.sessionId)),
    }
  }

  async post(
    path:
      | 'onboarding'
      | 'availability'
      | 'admin/policies'
      | 'invocations'
      | 'interactions/resolve'
      | 'operations/resolve'
      | 'operations/disclosure',
    body: Json | string,
  ): Promise<Json> {
    try {
      const response = await fetch(this.origin + '/gateway/v1/' + path, {
        method: 'POST',
        redirect: 'error',
        signal: AbortSignal.timeout(20_000),
        headers: { 'Content-Type': 'application/json', Authorization: this.#outbound },
        body: typeof body === 'string' ? body : JSON.stringify(body),
      })
      return await checkedReply(response)
    } catch (error) {
      if (error instanceof Failure) throw error
      throw Failure.unavailable()
    }
  }
}
